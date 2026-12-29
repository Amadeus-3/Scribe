import type { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { Prisma, PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { z } from 'zod';
import { findMediaModel, type VideoModel } from '../ai/media-models';
import { generateOpenRouterMusic } from '../ai/openrouter-music';
import {
  downloadOpenRouterVideo,
  getOpenRouterVideoStatus,
  submitOpenRouterVideo,
} from '../ai/openrouter-video';
import { recordAudit } from '../audit/audit-log';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { getOrDefaultBrandKitSnapshot } from '../brand/brand-kit-service';
import { EMPTY_USAGE, assertWithinBudget, recordUsage } from '../cost/usage';
import { getSettings } from '../domain/settings';
import { getMediaFileBytes, uploadMediaFile } from '../media/media-service';
import type { MediaStorage } from '../media/storage';
import { logger } from '../observability/logger';
import { mp3DurationMs } from '../speech/tts';
import {
  assertAssetInScope,
  mediaFileWhere,
  resolveScope,
  type ScopeNarrowing,
} from '../tenancy/scope';
import { AiDisclosureSchema, ReelSpecSchema, type ReelSpec } from './specs';

/**
 * Background music and moving pictures for reels. Both are extras: callers
 * carry on without them when a model fails or the budget is spent.
 */

/** A scene holds its last frame past this, which costs less than a longer clip. */
const MAX_CLIP_SECONDS = 8;

/**
 * Kept free when buying a clip. The voice is not optional, so an optional clip
 * must not use up the money the next rewrite needs for its text, picture and voice.
 */
const REWRITE_RESERVE_USD = 0.25;

interface ReelMediaOptions {
  apiKey: string;
  fetchFn?: typeof fetch;
  scope?: ScopeNarrowing;
}

const shortHash = (parts: unknown) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex').slice(0, 32);

async function loadReel(
  db: PrismaClient,
  actor: Actor,
  assetId: string,
  scope: ScopeNarrowing | undefined,
) {
  const scoped = await assertAssetInScope(db, assetId, resolveScope(actor, scope));
  const tenant = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  authorize(actor, 'asset.edit', tenant);
  const [asset, settings] = await Promise.all([
    db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } }),
    getSettings(db, scoped.organizationId),
  ]);
  // The budget is the organisation's; the brand only labels the spend.
  const budget = {
    organizationId: scoped.organizationId,
    campaignId: asset.campaignId,
    assetId: asset.id,
  };
  return { asset, settings, tenant, budget, spend: { ...budget, brandId: scoped.brandId } };
}

/** An instrumental track that fits the topic, or null when music is off. */
export async function generateReelMusic(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  assetId: string,
  options: ReelMediaOptions,
): Promise<string | null> {
  const { asset, settings, tenant, budget, spend } = await loadReel(
    db,
    actor,
    assetId,
    options.scope,
  );
  const { enabled, model } = settings.media_models.music;
  if (!enabled) return null;

  const { voice } = await getOrDefaultBrandKitSnapshot(db, actor, tenant.brandId, tenant);
  const prompt = [
    `Instrumental background music for a short social video about: ${asset.title}.`,
    `Mood: ${voice.tone}.`,
    'Steady tempo, light arrangement that leaves room for a narrator, loops cleanly.',
    'No vocals, no lyrics, no spoken words.',
  ].join(' ');
  // Editing a scene re-renders the reel, and must not buy a new track.
  const cacheTag = `music:${shortHash({ model, prompt })}`;
  const cached = await db.mediaFile.findFirst({
    where: { ...mediaFileWhere(tenant), tags: { has: cacheTag } },
  });
  if (cached) return cached.id;

  const listPrice = findMediaModel(settings.media_catalog, 'music', model)?.usdPerTrack ?? 0;
  await assertWithinBudget(db, { ...budget, plannedUsd: listPrice });
  const track = await generateOpenRouterMusic({
    apiKey: options.apiKey,
    model,
    prompt,
    fetchFn: options.fetchFn,
  });
  const costUsd = track.costUsd ?? listPrice;
  await recordUsage(db, {
    ...spend,
    provider: 'openrouter',
    model,
    purpose: 'reel_music',
    unit: 'track',
    quantity: 1,
    usage: { ...EMPTY_USAGE },
    costUsd,
  });
  const { file } = await uploadMediaFile(
    db,
    storage,
    actor,
    {
      brandId: tenant.brandId,
      bytes: track.audio,
      source: 'GENERATED',
      tags: ['reel-music', cacheTag],
      durationMs: mp3DurationMs(track.audio),
      provenance: { provider: 'openrouter', model, prompt, costUsd },
      allowedMimes: ['audio/mpeg', 'audio/wav'],
    },
    tenant,
  );
  return file.id;
}

/** One clip on its way. Small and serialisable, so it can sit in a job's state. */
export const ReelClipJobSchema = z.object({
  sceneIndex: z.number().int().nonnegative(),
  /** Set once the file is ready. */
  mediaFileId: z.string().min(1).nullable(),
  pollingUrl: z.string().url().nullable(),
  cacheTag: z.string().min(1),
  model: z.string().min(1),
  seconds: z.number().positive(),
  estimatedUsd: z.number().nonnegative(),
});
export type ReelClipJob = z.infer<typeof ReelClipJobSchema>;

/** The shortest clip that covers the scene, within what the model can make. */
export function pickClipSeconds(durations: readonly number[], sceneMs: number): number {
  const sorted = [...durations].sort((a, b) => a - b);
  const affordable = sorted.filter((seconds) => seconds <= MAX_CLIP_SECONDS);
  const options = affordable.length > 0 ? affordable : sorted.slice(0, 1);
  return options.find((seconds) => seconds * 1000 >= sceneMs) ?? options.at(-1) ?? 5;
}

/** Which scenes move: the first ones that show an AI-made picture. */
export function pickClipScenes(
  spec: ReelSpec,
  generatedImageIds: ReadonlySet<string>,
  limit: number,
): Array<{ sceneIndex: number; imageId: string }> {
  return spec.scenes
    .flatMap(({ imageId }, sceneIndex) =>
      imageId && generatedImageIds.has(imageId) ? [{ sceneIndex, imageId }] : [],
    )
    .slice(0, limit);
}

function clipRequest(model: VideoModel, description: string, seconds: number) {
  return {
    model: model.id,
    prompt: `${description}. Bring this scene to life with subtle, natural motion and one slow camera move. One continuous shot. No text, no captions, no logos.`,
    durationSeconds: seconds,
    resolution: model.resolution,
    aspectRatio: '9:16',
  };
}

async function toFirstFrame(picture: Buffer): Promise<string> {
  const jpeg = await sharp(picture)
    .resize(1080, 1920, { fit: 'cover' })
    .jpeg({ quality: 88 })
    .toBuffer();
  return `data:image/jpeg;base64,${jpeg.toString('base64')}`;
}

/**
 * Ask for the moving pictures of a reel. Only pictures Plurafold generated are
 * animated: a client's own photos of people and products stay as they are.
 */
export async function startReelClips(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: { assetId: string; sceneDurationsMs: readonly number[] },
  options: ReelMediaOptions,
): Promise<ReelClipJob[]> {
  const { asset, settings, tenant, budget } = await loadReel(
    db,
    actor,
    args.assetId,
    options.scope,
  );
  const { clipsPerReel, model: modelId } = settings.media_models.video;
  if (clipsPerReel === 0) return [];
  const model = findMediaModel(settings.media_catalog, 'video', modelId);
  if (!model) {
    throw new Error(
      `Plurafold does not know the video model ${modelId}. Pick another in Settings.`,
    );
  }

  const spec = ReelSpecSchema.parse(asset.spec);
  const imageIds = spec.scenes.flatMap(({ imageId }) => (imageId ? [imageId] : []));
  const pictures = await db.mediaFile.findMany({
    where: { ...mediaFileWhere(tenant), id: { in: imageIds }, source: 'GENERATED' },
    select: { id: true, description: true },
  });
  const descriptions = new Map(pictures.map((row) => [row.id, row.description ?? asset.title]));

  const jobs: ReelClipJob[] = [];
  let pendingUsd = 0;
  for (const { sceneIndex, imageId } of pickClipScenes(
    spec,
    new Set(descriptions.keys()),
    clipsPerReel,
  )) {
    const seconds = pickClipSeconds(model.durations, args.sceneDurationsMs[sceneIndex] ?? 0);
    const request = clipRequest(model, descriptions.get(imageId) ?? asset.title, seconds);
    const cacheTag = `clip:${shortHash({ imageId, ...request })}`;
    const estimatedUsd = Number((seconds * model.usdPerSecond).toFixed(6));
    const job = { sceneIndex, cacheTag, model: model.id, seconds, estimatedUsd };

    const ordered = jobs.find((other) => other.cacheTag === cacheTag);
    if (ordered) {
      // The same picture for the same time is the same clip: buy it once.
      jobs.push({ ...ordered, sceneIndex });
      continue;
    }

    const cached = await db.mediaFile.findFirst({
      where: { ...mediaFileWhere(tenant), tags: { has: cacheTag } },
    });
    if (cached) {
      jobs.push({ ...job, mediaFileId: cached.id, pollingUrl: null });
      continue;
    }

    try {
      // Earlier clips are not billed yet, so they are counted here.
      await assertWithinBudget(db, {
        ...budget,
        plannedUsd: pendingUsd + estimatedUsd + REWRITE_RESERVE_USD,
      });
      const { pollingUrl } = await submitOpenRouterVideo({
        ...request,
        apiKey: options.apiKey,
        firstFrame: model.firstFrame
          ? await toFirstFrame((await getMediaFileBytes(db, storage, actor, imageId, tenant)).body)
          : undefined,
        // A retried step gets the job it already started, not a second bill.
        idempotencyKey: shortHash({ assetId: asset.id, version: asset.currentVersion, cacheTag }),
        fetchFn: options.fetchFn,
      });
      pendingUsd += estimatedUsd;
      jobs.push({ ...job, mediaFileId: null, pollingUrl });
    } catch (err) {
      // Clips already on their way are paid for, so they must not be lost.
      if (jobs.length === 0) throw err;
      logger.warn(
        { assetId: asset.id, sceneIndex, error: err instanceof Error ? err.message : 'unknown' },
        'could not start another reel clip; going on with the ones that started',
      );
      break;
    }
  }
  return jobs;
}

export type ReelClipResult =
  | { state: 'running' }
  | { state: 'ready'; mediaFileId: string }
  | { state: 'failed'; reason: string };

/** Look at one job and, when it is done, store the clip and record its cost. */
export async function collectReelClip(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: { assetId: string; job: ReelClipJob },
  options: ReelMediaOptions,
): Promise<ReelClipResult> {
  const { job } = args;
  if (job.mediaFileId) return { state: 'ready', mediaFileId: job.mediaFileId };
  if (!job.pollingUrl) return { state: 'failed', reason: 'The clip was never started.' };

  const { tenant } = await loadReel(db, actor, args.assetId, options.scope);
  // A repeated check after the file was stored must not record the cost twice.
  const stored = await db.mediaFile.findFirst({
    where: { ...mediaFileWhere(tenant), tags: { has: job.cacheTag } },
  });
  if (stored) return { state: 'ready', mediaFileId: stored.id };

  const { apiKey, fetchFn } = options;
  const status = await getOpenRouterVideoStatus({ apiKey, pollingUrl: job.pollingUrl, fetchFn });
  if (status.state === 'running') return status;
  if (status.state === 'failed') {
    logger.warn(
      { assetId: args.assetId, model: job.model, reason: status.reason },
      'reel clip failed; keeping the still picture',
    );
    if (status.costUsd) await recordReelClipCost(db, actor, args, status.costUsd, options.scope);
    return { state: 'failed', reason: status.reason };
  }

  const bytes = await downloadOpenRouterVideo({
    apiKey,
    downloadUrl: status.downloadUrl,
    fetchFn,
  });
  const costUsd = status.costUsd ?? job.estimatedUsd;
  const { file } = await uploadMediaFile(
    db,
    storage,
    actor,
    {
      brandId: tenant.brandId,
      bytes,
      source: 'GENERATED',
      tags: ['reel-clip', job.cacheTag],
      durationMs: job.seconds * 1000,
      provenance: { provider: 'openrouter', model: job.model, costUsd },
      allowedMimes: ['video/mp4'],
    },
    tenant,
  );
  await recordReelClipCost(db, actor, args, costUsd, options.scope);
  return { state: 'ready', mediaFileId: file.id };
}

/** Also used when a job is given up on: it may still finish, and be billed. */
export async function recordReelClipCost(
  db: PrismaClient,
  actor: Actor,
  args: { assetId: string; job: ReelClipJob },
  costUsd: number,
  scope?: ScopeNarrowing,
): Promise<void> {
  const { spend } = await loadReel(db, actor, args.assetId, scope);
  await recordUsage(db, {
    ...spend,
    provider: 'openrouter',
    model: args.job.model,
    purpose: 'reel_clip',
    unit: 'video_seconds',
    quantity: args.job.seconds,
    usage: { ...EMPTY_USAGE },
    costUsd,
  });
}

/** Keep the AI label honest: it travels with the export to the client. */
export async function discloseReelMedia(
  db: PrismaClient,
  actor: Actor,
  args: { assetId: string; version: number; voice: boolean; video: boolean },
  scope?: ScopeNarrowing,
): Promise<void> {
  const { asset, tenant } = await loadReel(db, actor, args.assetId, scope);
  const current = AiDisclosureSchema.parse(asset.aiDisclosure ?? {});
  const next = {
    ...current,
    voiceGenerated: args.voice,
    videoGenerated: args.video,
    recommendedPlatformLabel: args.video
      ? ('made_with_ai' as const)
      : current.recommendedPlatformLabel,
  };
  await db.$transaction(async (tx) => {
    const saved = await tx.mediaAsset.updateMany({
      where: { id: asset.id, currentVersion: args.version },
      data: { aiDisclosure: next as Prisma.InputJsonValue },
    });
    if (saved.count === 0) return;
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'asset.disclosureUpdated',
      entityType: 'MediaAsset',
      entityId: asset.id,
      ...tenant,
      metadata: { version: args.version, voice: args.voice, video: args.video },
    });
  });
}
