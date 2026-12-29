import { z } from 'zod';
import { MediaCatalogSchema, type MediaCatalog, type VideoModel } from './media-models';
import { openRouterMediaRequest, type MediaFetch } from './openrouter-http';

/** Reads OpenRouter's model lists into the catalog the Settings pickers use. */

const EnumSchema = z.object({ values: z.array(z.string()).optional() }).passthrough();
const RangeSchema = z
  .object({ min: z.number().optional(), max: z.number().optional() })
  .passthrough();
const NamedSchema = z.object({ id: z.string().min(1), name: z.string().min(1) });
const listOf = <T extends z.ZodTypeAny>(item: T) => z.object({ data: z.array(item) });

const RawImageSchema = NamedSchema.extend({
  supported_parameters: z.object({ output_format: EnumSchema.optional() }).passthrough().nullish(),
});
const RawSpeechSchema = NamedSchema.extend({
  output_modalities: z.array(
    z.object({
      type: z.string(),
      supported_parameters: z
        .object({
          voice: EnumSchema.optional(),
          speed: RangeSchema.optional(),
          timestamp_granularities: EnumSchema.optional(),
          response_format: EnumSchema.optional(),
        })
        .passthrough()
        .nullish(),
    }),
  ),
});
const RawPricedSchema = NamedSchema.extend({
  pricing: z
    .object({
      prompt: z.string().optional(),
      completion: z.string().optional(),
      request: z.string().optional(),
    })
    .passthrough()
    .nullish(),
});
const RawVideoSchema = NamedSchema.extend({
  supported_resolutions: z.array(z.string()).nullish(),
  supported_aspect_ratios: z.array(z.string()).nullish(),
  supported_durations: z.array(z.number()).nullish(),
  supported_frame_images: z.array(z.string()).nullish(),
  supported_tasks: z.array(z.string()).nullish(),
  required_input_modalities: z.array(z.string()).nullish(),
  pricing_skus: z.record(z.string(), z.string()).nullish(),
});
type RawVideo = z.infer<typeof RawVideoSchema>;

/** Batch variants answer hours later, which no Plurafold step waits for. */
const isLive = ({ id }: { id: string }) => !id.endsWith(':batch');

const RESOLUTION_HEIGHTS: Record<string, number> = {
  '360p': 360,
  '480p': 480,
  '720p': 720,
  '768p': 768,
  '1080p': 1080,
  '2k': 1440,
  '4k': 2160,
};

/** The cheapest size that still looks sharp in a 1080x1920 reel. */
export function pickReelResolution(resolutions: readonly string[]): string | null {
  const known = resolutions
    .flatMap((name) => {
      const height = RESOLUTION_HEIGHTS[name.toLowerCase()];
      return height ? [{ name, height }] : [];
    })
    .sort((a, b) => a.height - b.height);
  return (known.find(({ height }) => height >= 720) ?? known.at(-1))?.name ?? null;
}

/** Price of one silent second, or null when OpenRouter's price list cannot say. */
export function videoUsdPerSecond(
  skus: Readonly<Record<string, string>>,
  resolution: string,
): number | null {
  const size = resolution.toLowerCase();
  const price = (key: string, unit = 1): number | null => {
    const value = Number(skus[key] ?? Number.NaN);
    return Number.isFinite(value) && value >= 0 ? value * unit : null;
  };
  // Exact size first. "With audio" comes last, for models that always make sound.
  for (const suffix of [`_${size}`, '']) {
    const found =
      price(`duration_seconds_without_audio${suffix}`) ??
      price(`duration_seconds${suffix}`) ??
      price(`video_output_seconds${suffix}`) ??
      price(`cents_per_second_output${suffix}`, 0.01) ??
      price(`cents_per_second_output_high${suffix}`, 0.01) ??
      price(`cents_per_video_output_second${suffix}`, 0.01) ??
      price(`duration_seconds_with_audio${suffix}`);
    if (found !== null) return found;
  }
  const perToken =
    price(`video_tokens_${size}`) ?? price('video_tokens_without_audio') ?? price('video_tokens');
  const height = RESOLUTION_HEIGHTS[size];
  if (perToken === null || !height) return null;
  // Token-priced models bill width x height x 24 frames / 1024 per second.
  return Number(((perToken * height * ((height * 16) / 9) * 24) / 1024).toFixed(6));
}

/** Null for models a reel cannot use: upscalers, avatars, no portrait format. */
export function normalizeVideoModel(raw: RawVideo): VideoModel | null {
  const resolution = pickReelResolution(raw.supported_resolutions ?? []);
  const durations = (raw.supported_durations ?? [])
    .filter((seconds) => Number.isInteger(seconds) && seconds > 0)
    .sort((a, b) => a - b);
  const textIsEnough = (raw.required_input_modalities ?? ['text']).every((m) => m === 'text');
  const canGenerate = !raw.supported_tasks || raw.supported_tasks.includes('generate');
  const portrait = raw.supported_aspect_ratios?.includes('9:16') ?? false;
  if (!resolution || durations.length === 0 || !textIsEnough || !canGenerate || !portrait) {
    return null;
  }
  const usdPerSecond = videoUsdPerSecond(raw.pricing_skus ?? {}, resolution);
  if (usdPerSecond === null) return null;
  return {
    id: raw.id,
    name: raw.name,
    durations,
    resolution,
    usdPerSecond,
    firstFrame: raw.supported_frame_images?.includes('first_frame') ?? false,
  };
}

export async function fetchMediaCatalog(options: {
  apiKey: string | undefined;
  now?: Date;
  fetchFn?: MediaFetch;
}): Promise<MediaCatalog> {
  const load = async <T extends z.ZodTypeAny>(path: string, item: T): Promise<z.infer<T>[]> => {
    const response = await openRouterMediaRequest({
      apiKey: options.apiKey,
      path,
      timeoutMs: 30_000,
      fetchFn: options.fetchFn,
    });
    return listOf(item).parse(await response.json()).data;
  };
  const [images, speech, speechPrices, audio, videos] = await Promise.all([
    load('/images/models', RawImageSchema),
    load('/audio/speech/models', RawSpeechSchema),
    load('/models?output_modalities=speech', RawPricedSchema),
    load('/models?output_modalities=audio', RawPricedSchema),
    load('/videos/models', RawVideoSchema),
  ]);
  const prices = new Map(speechPrices.map(({ id, pricing }) => [id, pricing]));

  return MediaCatalogSchema.parse({
    syncedAt: (options.now ?? new Date()).toISOString(),
    image: images
      .filter(isLive)
      .filter((model) => {
        const formats = model.supported_parameters?.output_format?.values;
        return !formats || formats.some((format) => format !== 'svg');
      })
      .map(({ id, name }) => ({ id, name })),
    voice: speech.filter(isLive).flatMap((model) => {
      const params = model.output_modalities.find(
        ({ type }) => type === 'speech',
      )?.supported_parameters;
      const pricing = prices.get(model.id);
      const perChar = Number(pricing?.prompt ?? Number.NaN);
      const formats = params?.response_format?.values;
      // Speech replies carry no cost, so a model is only usable when its price
      // follows from the text alone. Models billed per audio token are left out.
      if (!Number.isFinite(perChar) || Number(pricing?.completion ?? 0) !== 0) return [];
      if (formats && !formats.includes('mp3')) return [];
      const { min, max } = params?.speed ?? {};
      return [
        {
          id: model.id,
          name: model.name,
          voices: params?.voice?.values ?? [],
          wordTimings: params?.timestamp_granularities?.values?.includes('word') ?? false,
          speed: min !== undefined && max !== undefined ? { min, max } : null,
          usdPerMillionChars: Number((perChar * 1_000_000).toFixed(6)),
        },
      ];
    }),
    // Songs are priced per request; talking models are priced per token.
    music: audio.filter(isLive).flatMap(({ id, name, pricing }) => {
      const usdPerTrack = Number(pricing?.request ?? 0);
      return usdPerTrack > 0 ? [{ id, name, usdPerTrack }] : [];
    }),
    video: videos.filter(isLive).flatMap((model) => normalizeVideoModel(model) ?? []),
  });
}
