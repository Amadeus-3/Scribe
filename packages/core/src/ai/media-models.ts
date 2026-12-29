import { z } from 'zod';

/**
 * Which image, voice, music and video models can be picked, with the facts
 * Plurafold needs before it calls one: voices, clip lengths and price. Synced from
 * OpenRouter in Settings; until then the recommended models below are used.
 */
export const MediaCatalogSchema = z.object({
  syncedAt: z.string().datetime().nullable(),
  image: z.array(z.object({ id: z.string().min(1), name: z.string().min(1) })),
  voice: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      voices: z.array(z.string()),
      /** Without them, captions are spread evenly over the audio. */
      wordTimings: z.boolean(),
      speed: z.object({ min: z.number(), max: z.number() }).nullable(),
      usdPerMillionChars: z.number().nonnegative(),
    }),
  ),
  music: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      usdPerTrack: z.number().nonnegative(),
    }),
  ),
  video: z.array(
    z.object({
      id: z.string().min(1),
      name: z.string().min(1),
      durations: z.array(z.number().int().positive()).min(1),
      /** The size used for reels, and what one second of it costs. */
      resolution: z.string().min(1),
      usdPerSecond: z.number().nonnegative(),
      /** Can bring an existing picture to life; the others only read a description. */
      firstFrame: z.boolean(),
    }),
  ),
});
export type MediaCatalog = z.infer<typeof MediaCatalogSchema>;
export type VoiceModel = MediaCatalog['voice'][number];
export type VideoModel = MediaCatalog['video'][number];

const range = (from: number, to: number) =>
  Array.from({ length: to - from + 1 }, (_, i) => from + i);

const ELEVENLABS_VOICES =
  'george sarah adam alice bella bill brian callum charlie chris daniel eric harry jessica laura liam lily matilda river roger will'.split(
    ' ',
  );

/**
 * Best models per job as of 2026-12-24, ranked with Artificial Analysis and
 * EQ-Bench scores against OpenRouter prices. First is the default.
 */
export const RECOMMENDED_MODELS = {
  text: [
    {
      id: '~anthropic/claude-opus-latest',
      name: 'Claude Opus (latest)',
      note: 'best long-form writing for its price',
    },
    {
      id: '~anthropic/claude-sonnet-latest',
      name: 'Claude Sonnet (latest)',
      note: 'half the price of Opus',
    },
    { id: 'anthropic/claude-fable-5.2', name: 'Claude Fable 5.2', note: 'premium writing' },
    {
      id: 'openai/gpt-6.3-astra',
      name: 'GPT-6.3 Astra',
      note: 'premium, best at following instructions',
    },
    { id: 'moonshotai/kimi-k3.1-pro', name: 'Kimi K3.1 Pro', note: 'strong writing, low price' },
    { id: 'google/gemini-4-neon', name: 'Gemini 4 Neon', note: 'strong all-rounder' },
    {
      id: '~anthropic/claude-haiku-latest',
      name: 'Claude Haiku (latest)',
      note: 'cheapest, good for campaign ideas',
    },
  ],
  image: [
    { id: 'google/gemini-nano-banana-3', note: 'near the top at about $0.03 a picture' },
    { id: 'openai/gpt-image-2.6-sunburst', note: 'highest rated, up to $0.21 a picture' },
    { id: 'openai/gpt-image-2.6-flare', note: 'close second to Sunburst' },
    { id: 'microsoft/mai-image-2.7', note: 'near the top at about $0.03 a picture' },
    { id: 'meta/muse-image-2', note: 'about $0.01 a picture' },
  ],
  voice: [
    { id: 'elevenlabs/eleven-v4-turbo', note: 'top quality with exact captions' },
    { id: 'elevenlabs/eleven-v4', note: 'most expressive, twice the price' },
    { id: 'fish-audio/s3-pro', note: 'close quality, under half the price' },
    { id: 'qwen/qwen-audio-3.1-tts-plus', note: 'highest rated, estimated captions' },
  ],
  music: [
    { id: 'google/lyria-3-clip-preview', note: '30 second track, enough to loop under a reel' },
    { id: 'google/lyria-3-pro-preview', note: 'full song' },
    { id: 'google/lyria-4', note: 'full song, newest' },
  ],
  video: [
    { id: 'alibaba/happywan', note: 'best at bringing a picture to life for its price' },
    { id: 'minimax/hailuo-3-max', note: 'a little cheaper' },
    { id: 'meta/muse-video-2', note: 'top from a description, cannot start from a picture' },
    { id: 'google/veo-3.1-lite', note: 'cheapest' },
    { id: 'bytedance/seedance-2.6', note: 'highest rated, needs a higher cost limit per asset' },
  ],
} as const;

/** The recommended models as OpenRouter described them on 2026-12-24. */
export const DEFAULT_MEDIA_CATALOG: MediaCatalog = {
  syncedAt: null,
  image: [
    { id: 'google/gemini-nano-banana-3', name: 'Google: Nano Banana 3' },
    { id: 'openai/gpt-image-2.6-sunburst', name: 'OpenAI: GPT Image 2.6 Sunburst' },
    { id: 'openai/gpt-image-2.6-flare', name: 'OpenAI: GPT Image 2.6 Flare' },
    { id: 'microsoft/mai-image-2.7', name: 'Microsoft AI: MAI-Image-2.7' },
    { id: 'meta/muse-image-2', name: 'Meta: Muse Image 2' },
  ],
  voice: [
    {
      id: 'elevenlabs/eleven-v4-turbo',
      name: 'ElevenLabs: Eleven v4 Turbo',
      voices: ELEVENLABS_VOICES,
      wordTimings: true,
      speed: null,
      usdPerMillionChars: 40,
    },
    {
      id: 'elevenlabs/eleven-v4',
      name: 'ElevenLabs: Eleven v4',
      voices: ELEVENLABS_VOICES,
      wordTimings: true,
      speed: null,
      usdPerMillionChars: 80,
    },
    {
      id: 'fish-audio/s3-pro',
      name: 'Fish Audio: S3 Pro',
      voices: [],
      wordTimings: true,
      speed: { min: 0.5, max: 2 },
      usdPerMillionChars: 15,
    },
    {
      id: 'qwen/qwen-audio-3.1-tts-plus',
      name: 'Qwen: Qwen-Audio-3.1-TTS Plus',
      voices: ['longanlingxin_v3.1', 'xunanchuan_v3.1', 'longanhuan_v3.1', 'longanfengyue_v3.1'],
      wordTimings: false,
      speed: { min: 0.5, max: 2 },
      usdPerMillionChars: 30,
    },
  ],
  music: [
    { id: 'google/lyria-3-clip-preview', name: 'Google: Lyria 3 Clip', usdPerTrack: 0.04 },
    { id: 'google/lyria-3-pro-preview', name: 'Google: Lyria 3 Pro', usdPerTrack: 0.08 },
    { id: 'google/lyria-4', name: 'Google: Lyria 4', usdPerTrack: 0.1 },
  ],
  video: [
    {
      id: 'alibaba/happywan',
      name: 'Alibaba: HappyWan',
      durations: range(2, 45),
      resolution: '720p',
      usdPerSecond: 0.1,
      firstFrame: true,
    },
    {
      id: 'minimax/hailuo-3-max',
      name: 'MiniMax: H3 Max',
      durations: range(5, 15),
      resolution: '768p',
      usdPerSecond: 0.08,
      firstFrame: true,
    },
    {
      id: 'meta/muse-video-2',
      name: 'Meta: Muse Video 2',
      durations: range(4, 30),
      resolution: '720p',
      usdPerSecond: 0.08,
      firstFrame: false,
    },
    {
      id: 'google/veo-3.1-lite',
      name: 'Google: Veo 3.1 Lite',
      durations: [4, 6, 8],
      resolution: '720p',
      usdPerSecond: 0.03,
      firstFrame: true,
    },
    {
      id: 'bytedance/seedance-2.6',
      name: 'ByteDance: Seedance 2.6',
      durations: range(4, 30),
      resolution: '720p',
      usdPerSecond: 0.25272,
      firstFrame: true,
    },
  ],
};

/** The facts about a chosen model; a recommended one is known even if a sync dropped it. */
/**
 * The voice to save, or null when the model does not have it: every reel would
 * fail on it later. Voice ids are lowercase, so a capital letter is forgiven.
 */
export function resolveVoice(model: Pick<VoiceModel, 'voices'>, typed: string): string | null {
  const voice = typed.trim();
  if (!voice || voice === 'default') return 'default';
  if (model.voices.length === 0) return voice;
  return model.voices.find((known) => known.toLowerCase() === voice.toLowerCase()) ?? null;
}

export function findMediaModel<K extends 'voice' | 'music' | 'video'>(
  catalog: MediaCatalog,
  kind: K,
  id: string,
): MediaCatalog[K][number] | undefined {
  const byId = (models: ReadonlyArray<MediaCatalog[K][number]>) =>
    models.find((model) => model.id === id);
  return byId(catalog[kind]) ?? byId(DEFAULT_MEDIA_CATALOG[kind]);
}
