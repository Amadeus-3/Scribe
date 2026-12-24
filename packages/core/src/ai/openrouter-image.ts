import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { mapOpenRouterUsage, type LlmUsage } from '../cost/usage';
import { detectMimeFromBytes } from '../media/upload';
import { logger } from '../observability/logger';
import {
  MediaUsageSchema,
  OpenRouterMediaError,
  openRouterMediaRequest,
  type MediaFetch,
} from './openrouter-http';

/**
 * Article images are made while the person waits, and Cloudflare drops a page
 * request after 125 s. Stopping before that gives a message, not its error page.
 */
const IMAGE_TIMEOUT_MS = 110_000;

/** Ratios every major model takes. Models clamp to the nearest one they support. */
const ASPECT_RATIOS = new Set([
  '1:1',
  '4:3',
  '3:4',
  '3:2',
  '2:3',
  '4:5',
  '5:4',
  '16:9',
  '9:16',
  '21:9',
]);
const IMAGE_MIME_TYPES = new Set(['image/png', 'image/jpeg', 'image/webp']);

const ImageResponseSchema = z.object({
  data: z.array(z.object({ b64_json: z.string().min(1).nullish() })),
  usage: MediaUsageSchema,
});

export interface GeneratedImage {
  mimeType: string;
  dataBase64: string;
}

export interface OpenRouterImageResult {
  image: GeneratedImage;
  usage: LlmUsage;
  /** What OpenRouter charged. */
  costUsd: number;
}

export async function generateOpenRouterImage(options: {
  apiKey: string | undefined;
  model: string;
  prompt: string;
  quality?: 'low' | 'high';
  /** Ignored unless it is a common ratio: article ratios are written by a model. */
  aspectRatio?: string | null;
  fetchFn?: MediaFetch;
}): Promise<OpenRouterImageResult> {
  const prompt = options.prompt.trim();
  if (!prompt) throw new OpenRouterMediaError('Add an image prompt before generating an image.');
  const aspectRatio = options.aspectRatio?.replace(/\s/g, '');

  const response = await openRouterMediaRequest({
    apiKey: options.apiKey,
    path: '/images',
    model: options.model,
    body: {
      model: options.model,
      prompt,
      ...(options.quality ? { quality: options.quality } : {}),
      ...(aspectRatio && ASPECT_RATIOS.has(aspectRatio) ? { aspect_ratio: aspectRatio } : {}),
    },
    timeoutMs: IMAGE_TIMEOUT_MS,
    fetchFn: options.fetchFn,
  });

  const parsed = ImageResponseSchema.parse(await response.json());
  const dataBase64 = parsed.data[0]?.b64_json;
  if (!dataBase64) {
    throw new OpenRouterMediaError('The model returned no image. Try again or change the prompt.');
  }
  // The declared type can be missing or wrong, and some models return SVG.
  const mimeType = detectMimeFromBytes(Buffer.from(dataBase64, 'base64'));
  if (!mimeType || !IMAGE_MIME_TYPES.has(mimeType)) {
    throw new OpenRouterMediaError(
      `${options.model} returned a file that is not a PNG, JPEG or WebP picture. Pick another image model in Settings.`,
    );
  }
  if (parsed.usage?.cost == null) {
    logger.warn({ model: options.model }, 'image response had no cost; recording it as $0');
  }
  return {
    image: { mimeType, dataBase64 },
    usage: mapOpenRouterUsage(parsed.usage),
    costUsd: parsed.usage?.cost ?? 0,
  };
}
