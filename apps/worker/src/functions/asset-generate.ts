import { NonRetriableError } from 'inngest';
import {
  AssetGenerateRequestedDataSchema,
  BudgetExceededError,
  PIPELINE_EVENTS,
  systemActorFor,
  collectReelClip,
  createMediaStorageFromEnv,
  discloseReelMedia,
  generateAssetContent,
  generateReelMusic,
  getAsset,
  getOpenRouterApiKey,
  isTemporaryMediaError,
  logger,
  markAssetFailed,
  prisma,
  recordReelClipCost,
  startReelClips,
  synthesizeReelVoiceover,
  transitionAsset,
  type ReelClipJob,
  type ReelClipResult,
  type ReelSpec,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { eventTenant, eventTenantForFailure, tenantScope } from './tenant';

export const ASSET_GENERATE_CONFIG = {
  id: 'asset-generate',
  retries: 2 as const,
  concurrency: [
    { key: 'event.data.brandId', limit: 2 },
    // A second click while a reel is being made would buy its voice and music
    // twice. One at a time, the second run finds the first one's files.
    { key: 'event.data.assetId', limit: 1 },
  ] as [{ key: string; limit: number }, { key: string; limit: number }],
};

const LAST_ATTEMPT = ASSET_GENERATE_CONFIG.retries;

/** Clips usually take one to five minutes. After ten, the reel goes out without them. */
const CLIP_CHECK_INTERVAL = '30s';
const MAX_CLIP_CHECKS = 20;

/**
 * Music and moving pictures are extras: a reel is worth more than either.
 * `canRetry` is only for calls that are never billed twice.
 */
export async function optionalExtra<T>(
  what: string,
  fallback: T,
  run: () => Promise<T>,
  { canRetry = false }: { canRetry?: boolean } = {},
): Promise<T> {
  try {
    return await run();
  } catch (e) {
    if (canRetry && isTemporaryMediaError(e)) throw e;
    logger.warn(
      { what, error: e instanceof Error ? e.message : 'unknown' },
      'reel extra failed; continuing without it',
    );
    return fallback;
  }
}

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
  async ({ event, step, attempt }) => {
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
          return generateAssetContent(
            prisma,
            createMediaStorageFromEnv(),
            actor,
            payload.assetId,
            { openRouterApiKey },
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
                { apiKey: await getOpenRouterApiKey(prisma, actor), scope },
              )
            : undefined;
        return { version: asset.currentVersion, voiceover };
      }),
    );
    if (!render) return { status: 'skipped', reason: 'not_waiting_for_render' };

    const { version, voiceover } = render;
    let musicFileId: string | null = null;
    let clips: Array<{ sceneIndex: number; mediaFileId: string }> = [];
    if (voiceover) {
      const { assetId } = payload;
      const withKey = async <T>(run: (apiKey: string) => Promise<T>, fallback: T): Promise<T> => {
        const apiKey = await getOpenRouterApiKey(prisma, actor);
        return apiKey ? run(apiKey) : fallback;
      };

      musicFileId = await step.run('music', () =>
        optionalExtra('music', null, () =>
          withKey(
            (apiKey) =>
              generateReelMusic(prisma, createMediaStorageFromEnv(), actor, assetId, {
                apiKey,
                scope,
              }),
            null,
          ),
        ),
      );

      const jobs: ReelClipJob[] = await step.run('start-clips', () =>
        optionalExtra(
          'clips',
          [],
          () =>
            withKey(
              (apiKey) =>
                startReelClips(
                  prisma,
                  createMediaStorageFromEnv(),
                  actor,
                  { assetId, sceneDurationsMs: voiceover.map(({ durationMs }) => durationMs) },
                  { apiKey, scope },
                ),
              [],
            ),
          // Safe to repeat: the same clip is asked for under the same key, so a
          // job that did start is found again instead of being lost or billed twice.
          { canRetry: attempt < LAST_ATTEMPT },
        ),
      );
      clips = jobs.flatMap(({ sceneIndex, mediaFileId }) =>
        mediaFileId ? [{ sceneIndex, mediaFileId }] : [],
      );
      let waiting = jobs.filter(({ mediaFileId }) => !mediaFileId);
      for (let check = 1; waiting.length > 0 && check <= MAX_CLIP_CHECKS; check += 1) {
        await step.sleep(`wait-for-clips-${check}`, CLIP_CHECK_INTERVAL);
        const round = waiting;
        const results = await step.run(`check-clips-${check}`, async () => {
          const found: ReelClipResult[] = [];
          // One after the other: two scenes can share one clip, and the second
          // must see the file the first one stored.
          for (const job of round) {
            found.push(
              // A hiccup while asking is not a failed clip: ask again next round.
              await optionalExtra<ReelClipResult>('clip check', { state: 'running' }, () =>
                withKey<ReelClipResult>(
                  (apiKey) =>
                    collectReelClip(
                      prisma,
                      createMediaStorageFromEnv(),
                      actor,
                      { assetId, job },
                      { apiKey, scope },
                    ),
                  { state: 'failed', reason: 'No OpenRouter API key.' },
                ),
              ),
            );
          }
          return found;
        });
        waiting = round.filter((job, i) => {
          const result = results[i];
          if (result?.state === 'ready') {
            clips.push({ sceneIndex: job.sceneIndex, mediaFileId: result.mediaFileId });
          }
          return result?.state === 'running';
        });
      }
      if (waiting.length > 0) {
        const abandoned = waiting;
        await step.run('give-up-on-clips', async () => {
          const billed = new Map(abandoned.map((job) => [job.cacheTag, job]));
          for (const job of billed.values()) {
            await recordReelClipCost(prisma, actor, { assetId, job }, job.estimatedUsd, scope);
          }
        });
      }

      const media = {
        voice: voiceover.some(({ mediaFileId }) => mediaFileId !== null),
        video: clips.length > 0,
      };
      await step.run('disclose-ai-media', () =>
        discloseReelMedia(prisma, actor, { assetId, version, ...media }, scope),
      );
    }

    await step.sendEvent('request-render', {
      name: PIPELINE_EVENTS.assetRenderRequested,
      data: {
        ...scope,
        assetId: payload.assetId,
        version,
        voiceover,
        ...(voiceover ? { musicFileId, clips } : {}),
      },
    });
    return { status: 'render_requested', version };
  },
);
