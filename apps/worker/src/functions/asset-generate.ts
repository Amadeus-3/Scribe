import { NonRetriableError } from 'inngest';
import {
  AssetGenerateRequestedDataSchema,
  BudgetExceededError,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  createMediaStorageFromEnv,
  generateAssetContent,
  getAsset,
  getGeminiApiKeyForImageGeneration,
  getOpenRouterApiKey,
  getVoiceApiKey,
  markAssetFailed,
  prisma,
  synthesizeReelVoiceover,
  transitionAsset,
  type ReelSpec,
} from '@scribe/core';
import { inngest } from '../inngest/client';

export const ASSET_GENERATE_CONFIG = {
  id: 'asset-generate',
  retries: 2 as const,
  concurrency: [{ key: 'event.data.brandId', limit: 2 }] as [{ key: string; limit: number }],
};

/** The budget will not change inside a retry backoff, so retrying is pointless. */
async function withoutBudgetRetries<T>(run: () => Promise<T>): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (e instanceof BudgetExceededError) throw new NonRetriableError(e.message, { cause: e });
    throw e;
  }
}

/**
 * Take one asset from the queue to the renderer: write the content with AI
 * (unless a person already did), voice it if it is a reel, then ask for the
 * files. It never approves anything; the asset ends up waiting for a human.
 */
export const assetGenerateFn = inngest.createFunction(
  {
    ...ASSET_GENERATE_CONFIG,
    onFailure: async ({ event, error }) => {
      const inner = AssetGenerateRequestedDataSchema.safeParse(event.data.event?.data);
      if (!inner.success) return;
      await markAssetFailed(prisma, SYSTEM_ACTOR, inner.data.assetId, error.message, {
        organizationId: inner.data.organizationId,
        brandId: inner.data.brandId,
      });
    },
  },
  { event: PIPELINE_EVENTS.assetGenerateRequested },
  async ({ event, step }) => {
    const payload = AssetGenerateRequestedDataSchema.parse(event.data);
    const scope = { organizationId: payload.organizationId, brandId: payload.brandId };

    if (payload.mode === 'generate') {
      const result = await step.run('write-content', () =>
        withoutBudgetRetries(async () => {
          const openRouterApiKey = await getOpenRouterApiKey(prisma, SYSTEM_ACTOR);
          if (!openRouterApiKey) {
            throw new NonRetriableError('Save an OpenRouter API key in Settings first.');
          }
          // Pictures are optional: without a key the asset gets a text design.
          const geminiApiKey = await getGeminiApiKeyForImageGeneration(prisma, SYSTEM_ACTOR).catch(
            () => undefined,
          );
          return generateAssetContent(
            prisma,
            createMediaStorageFromEnv(),
            SYSTEM_ACTOR,
            payload.assetId,
            { openRouterApiKey, geminiApiKey },
            scope,
          );
        }),
      );
      if (result.status === 'skipped') return result;
    }

    const render = await step.run('prepare-render', () =>
      withoutBudgetRetries(async () => {
        const asset = await getAsset(prisma, SYSTEM_ACTOR, payload.assetId, scope);
        if (!asset) throw new NonRetriableError('Asset not found.');
        if (asset.status === 'QUEUED' || asset.status === 'GENERATING') {
          await transitionAsset(prisma, asset, 'RENDERING', SYSTEM_ACTOR, {
            action: 'asset.render.start',
            organizationId: payload.organizationId,
            renderError: null,
          });
        } else if (asset.status !== 'RENDERING') {
          return null;
        }

        const voiceover =
          asset.kind === 'REEL'
            ? await synthesizeReelVoiceover(
                prisma,
                createMediaStorageFromEnv(),
                SYSTEM_ACTOR,
                {
                  assetId: asset.id,
                  campaignId: asset.campaignId,
                  spec: asset.spec as ReelSpec,
                  language: asset.language,
                },
                {
                  elevenLabsApiKey: await getVoiceApiKey(prisma, SYSTEM_ACTOR, 'elevenlabs'),
                  openAiApiKey: await getVoiceApiKey(prisma, SYSTEM_ACTOR, 'openai'),
                  scope,
                },
              )
            : undefined;
        return { version: asset.currentVersion, voiceover };
      }),
    );
    if (!render) return { status: 'skipped', reason: 'not_waiting_for_render' };

    await step.sendEvent('request-render', {
      name: PIPELINE_EVENTS.assetRenderRequested,
      data: { ...scope, assetId: payload.assetId, ...render },
    });
    return { status: 'render_requested', version: render.version };
  },
);
