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
import {
  ElevenLabsTtsProvider,
  MockTtsProvider,
  OpenAiTtsProvider,
  WordTimestampSchema,
  hashVoiceoverCacheKey,
  type TtsProvider,
} from './tts';
import type { VoiceoverTrack } from './voiceover-track';

/** What a cached audio file remembers about itself (MediaFile.provenance). */
const CachedTrackSchema = z.object({
  voiceDurationMs: z.number().int().positive(),
  voiceWords: z.array(WordTimestampSchema),
});

export interface VoiceProviderKeys {
  elevenLabsApiKey?: string;
  openAiApiKey?: string;
}

const DEFAULT_VOICES = { openai: 'alloy', elevenlabs: 'JBFqnCBsd6RMkjVDRZzb' } as const;

/** Pick the configured voice provider; without a key, fall back to silent timing. */
export function selectVoiceProvider(
  settings: Pick<Settings, 'tts_provider' | 'tts_default_voice'>,
  keys: VoiceProviderKeys,
  fetchFn: typeof fetch = fetch,
): { provider: TtsProvider; voiceId: string; silent: boolean } {
  const custom = settings.tts_default_voice === 'default' ? null : settings.tts_default_voice;
  if (settings.tts_provider === 'elevenlabs' && keys.elevenLabsApiKey) {
    return {
      provider: new ElevenLabsTtsProvider(keys.elevenLabsApiKey, fetchFn),
      voiceId: custom ?? DEFAULT_VOICES.elevenlabs,
      silent: false,
    };
  }
  if (settings.tts_provider === 'openai' && keys.openAiApiKey) {
    return {
      provider: new OpenAiTtsProvider(keys.openAiApiKey, fetchFn),
      voiceId: custom ?? DEFAULT_VOICES.openai,
      silent: false,
    };
  }
  return { provider: new MockTtsProvider(), voiceId: 'silent', silent: true };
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
  options: VoiceProviderKeys & { fetchFn?: typeof fetch; scope?: ScopeNarrowing } = {},
): Promise<VoiceoverTrack[]> {
  const scoped = await assertAssetInScope(db, args.assetId, resolveScope(actor, options.scope));
  const tenant = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  const settings = await getSettings(db, scoped.organizationId);
  const { provider, voiceId, silent } = selectVoiceProvider(settings, options, options.fetchFn);
  const speed = args.spec.voice.speed;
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

    if (silent) {
      const timing = await provider.synthesize({ text, voiceId, speed });
      tracks.push({
        sceneIndex,
        mediaFileId: null,
        durationMs: timing.durationMs,
        words: timing.words,
      });
      continue;
    }

    const cacheTag = `tts:${hashVoiceoverCacheKey({ provider: provider.id, voiceId, text, speed }).slice(0, 32)}`;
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
    const costUsd =
      Math.round(
        (text.length / 1000) *
          settings.tts_pricing[provider.id === 'openai' ? 'openai' : 'elevenlabs'] *
          1e6,
      ) / 1e6;
    await recordUsage(db, {
      ...spendScope,
      provider: provider.id === 'openai' ? 'openai_tts' : 'elevenlabs',
      model: voiceId,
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
          model: voiceId,
          costUsd,
          voiceDurationMs: audio.durationMs,
          voiceWords: audio.words,
        },
        allowedMimes: ['audio/mpeg', 'audio/wav'],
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
