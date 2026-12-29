import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { ReelSpec } from '../assets/specs';
import type { Actor } from '../auth/authorize';
import { EMPTY_USAGE, assertWithinBudget, recordUsage } from '../cost/usage';
import { getSettings, type Settings } from '../domain/settings';
import { uploadMediaFile } from '../media/media-service';
import type { MediaStorage } from '../media/storage';
import {
  assertAssetInScope,
  mediaFileWhere,
  resolveScope,
  type ScopeNarrowing,
} from '../tenancy/scope';
import { findMediaModel } from '../ai/media-models';
import {
  MockTtsProvider,
  OpenRouterTtsProvider,
  WordTimestampSchema,
  hashVoiceoverCacheKey,
} from './tts';
import type { VoiceoverTrack } from './voiceover-track';

/** What a cached audio file remembers about itself (MediaFile.provenance). */
const CachedTrackSchema = z.object({
  voiceDurationMs: z.number().int().positive(),
  voiceWords: z.array(WordTimestampSchema),
});

/** The chosen voice, or null when voice-over is off or no key is saved. */
export function selectVoice(
  settings: Pick<Settings, 'media_models' | 'media_catalog'>,
  apiKey: string | undefined,
  fetchFn?: typeof fetch,
): { provider: OpenRouterTtsProvider; model: string; voiceId: string; usdPerChar: number } | null {
  const { enabled, model: id, voice } = settings.media_models.voice;
  if (!enabled || !apiKey) return null;
  const model = findMediaModel(settings.media_catalog, 'voice', id);
  if (!model) {
    throw new Error(`Plurafold does not know the voice model ${id}. Pick another in Settings.`);
  }
  return {
    provider: new OpenRouterTtsProvider(apiKey, model, fetchFn),
    model: id,
    voiceId: voice,
    usdPerChar: model.usdPerMillionChars / 1_000_000,
  };
}

/**
 * Voice every scene of a reel. Audio is cached per text + voice, so editing one
 * scene only pays for that scene again.
 */
export async function synthesizeReelVoiceover(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: { assetId: string; campaignId: string | null; spec: ReelSpec; language: string },
  options: { apiKey?: string; fetchFn?: typeof fetch; scope?: ScopeNarrowing } = {},
): Promise<VoiceoverTrack[]> {
  const scoped = await assertAssetInScope(db, args.assetId, resolveScope(actor, options.scope));
  const tenant = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  const settings = await getSettings(db, scoped.organizationId);
  const voice = selectVoice(settings, options.apiKey, options.fetchFn);
  const speed = voice?.provider.speedFor(args.spec.voice.speed) ?? args.spec.voice.speed;
  // The budget is the organisation's; the brand only labels the spend.
  const budgetScope = {
    organizationId: scoped.organizationId,
    campaignId: args.campaignId,
    assetId: args.assetId,
  };
  const spendScope = { ...budgetScope, brandId: scoped.brandId };

  const tracks: VoiceoverTrack[] = [];
  for (const [sceneIndex, scene] of args.spec.scenes.entries()) {
    const text = scene.voiceover.trim();
    if (!text) {
      tracks.push({
        sceneIndex,
        mediaFileId: null,
        durationMs: Math.round((scene.durationSeconds ?? 2.5) * 1000),
        words: [],
      });
      continue;
    }

    if (!voice) {
      const timing = await new MockTtsProvider().synthesize({ text, voiceId: 'silent', speed });
      tracks.push({
        sceneIndex,
        mediaFileId: null,
        durationMs: timing.durationMs,
        words: timing.words,
      });
      continue;
    }

    const { provider, model, voiceId, usdPerChar } = voice;
    const cacheKey = hashVoiceoverCacheKey({ provider: provider.id, model, voiceId, text, speed });
    const cacheTag = `tts:${cacheKey.slice(0, 32)}`;
    const cached = await db.mediaFile.findFirst({
      where: { ...mediaFileWhere(tenant), tags: { has: cacheTag } },
    });
    const cachedMeta = cached ? CachedTrackSchema.safeParse(cached.provenance) : null;
    if (cached && cachedMeta?.success) {
      tracks.push({
        sceneIndex,
        mediaFileId: cached.id,
        durationMs: cachedMeta.data.voiceDurationMs,
        words: cachedMeta.data.voiceWords,
      });
      continue;
    }

    await assertWithinBudget(db, budgetScope);
    const audio = await provider.synthesize({ text, voiceId, speed, language: args.language });
    // Speech replies carry no cost, so it is worked out from the list price.
    const costUsd = Math.round(text.length * usdPerChar * 1e6) / 1e6;
    await recordUsage(db, {
      ...spendScope,
      provider: 'openrouter',
      model,
      purpose: 'tts_voiceover',
      unit: 'audio_seconds',
      quantity: Math.round(audio.durationMs / 1000),
      usage: { ...EMPTY_USAGE },
      costUsd,
    });
    const { file } = await uploadMediaFile(
      db,
      storage,
      actor,
      {
        brandId: scoped.brandId,
        bytes: audio.audioBytes,
        source: 'GENERATED',
        tags: ['voiceover', cacheTag],
        durationMs: audio.durationMs,
        provenance: {
          provider: provider.id,
          model,
          costUsd,
          voiceDurationMs: audio.durationMs,
          voiceWords: audio.words,
        },
        allowedMimes: ['audio/mpeg'],
      },
      tenant,
    );
    tracks.push({
      sceneIndex,
      mediaFileId: file.id,
      durationMs: audio.durationMs,
      words: audio.words,
    });
  }
  return tracks;
}
