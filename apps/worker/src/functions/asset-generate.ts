import { NonRetriableError } from 'inngest';
import {
  AssetGenerateRequestedDataSchema,
  BudgetExceededError,
  PIPELINE_EVENTS,
  systemActorFor,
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
import { eventTenant, eventTenantForFailure, tenantScope } from './tenant';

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
 *
 * Runs as the system actor of the asset's organisation, read from the
 * database; a payload naming another organisation or brand stops the run.
 */
export const assetGenerateFn = inngest.createFunction(
  {
    ...ASSET_GENERATE_CONFIG,
    onFailure: async ({ event, error }) => {
      const inner = AssetGenerateRequestedDataSchema.safeParse(event.data.event?.data);
      if (!inner.success) return;
      const tenant = await eventTenantForFailure(
        prisma,
        { kind: 'asset', id: inner.data.assetId },
        { organizationId: inner.data.organizationId, brandId: inner.data.brandId },
      );
      if (!tenant) return;
      await markAssetFailed(
        prisma,
        systemActorFor(tenant.organizationId),
        inner.data.assetId,
        error.message,
        tenantScope(tenant),
      );
    },
  },
  { event: PIPELINE_EVENTS.assetGenerateRequested },
  async ({ event, step }) => {
    const payload = AssetGenerateRequestedDataSchema.parse(event.data);
    const tenant = await step.run('resolve-tenant', async () => {
      const found = await eventTenant(
        prisma,
        { kind: 'asset', id: payload.assetId },
        { organizationId: payload.organizationId, brandId: payload.brandId },
      );
      if (!found) throw new NonRetriableError('Asset not found.');
      return found;
    });
    const actor = systemActorFor(tenant.organizationId);
    const scope = tenantScope(tenant);

    if (payload.mode === 'generate') {
      const result = await step.run('write-content', () =>
        withoutBudgetRetries(async () => {
          const openRouterApiKey = await getOpenRouterApiKey(prisma, actor);
          if (!openRouterApiKey) {
            throw new NonRetriableError('Save an OpenRouter API key in Settings first.');
          }
          // Pictures are optional: without a key the asset gets a text design.
          const geminiApiKey = await getGeminiApiKeyForImageGeneration(prisma, actor).catch(
            () => undefined,
          );
          return generateAssetContent(
            prisma,
            createMediaStorageFromEnv(),
            actor,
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
        const asset = await getAsset(prisma, actor, payload.assetId, scope);
        if (!asset) throw new NonRetriableError('Asset not found.');
        if (asset.status === 'QUEUED' || asset.status === 'GENERATING') {
          await transitionAsset(prisma, asset, 'RENDERING', actor, {
            action: 'asset.render.start',
            organizationId: scope.organizationId,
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
                actor,
                {
                  assetId: asset.id,
                  campaignId: asset.campaignId,
                  spec: asset.spec as ReelSpec,
                  language: asset.language,
                },
                {
                  elevenLabsApiKey: await getVoiceApiKey(prisma, actor, 'elevenlabs'),
                  openAiApiKey: await getVoiceApiKey(prisma, actor, 'openai'),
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
