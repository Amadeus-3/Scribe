import { Buffer } from 'node:buffer';
import { z } from 'zod';
import {
  MediaUsageSchema,
  OpenRouterMediaError,
  openRouterMediaRequest,
  type MediaFetch,
} from './openrouter-http';

const REQUEST_TIMEOUT_MS = 60_000;
const DOWNLOAD_TIMEOUT_MS = 180_000;
/** A few seconds of 1080p is well under this. */
const MAX_VIDEO_BYTES = 100 * 1024 * 1024;

/** Jobs can live on a regional host. The API key goes to these and nowhere else. */
const OPENROUTER_ORIGINS = new Set([
  'https://openrouter.ai',
  'https://eu.openrouter.ai',
  'https://us.openrouter.ai',
]);

const SubmittedSchema = z.object({ id: z.string().min(1), polling_url: z.string().url() });
const StatusSchema = z.object({
  status: z.string(),
  error: z.unknown().optional(),
  unsigned_urls: z.array(z.string().url()).nullish(),
  usage: MediaUsageSchema,
});

export type VideoJobStatus =
  | { state: 'running' }
  | { state: 'completed'; downloadUrl: string; costUsd: number | null }
  | { state: 'failed'; reason: string; costUsd: number | null };

function assertVideoUrl(url: string): string {
  const { origin, pathname } = new URL(url);
  if (!OPENROUTER_ORIGINS.has(origin) || !pathname.startsWith('/api/v1/videos/')) {
    throw new OpenRouterMediaError('OpenRouter returned a video address outside its own API.');
  }
  return url;
}

/** Start one clip. The same `idempotencyKey` never starts, or bills, a second job. */
export async function submitOpenRouterVideo(options: {
  apiKey: string | undefined;
  model: string;
  prompt: string;
  durationSeconds: number;
  resolution: string;
  aspectRatio: string;
  /** Data URL of the picture to bring to life. */
  firstFrame?: string;
  idempotencyKey: string;
  fetchFn?: MediaFetch;
}): Promise<{ pollingUrl: string }> {
  const response = await openRouterMediaRequest({
    apiKey: options.apiKey,
    path: '/videos',
    model: options.model,
    headers: { 'Idempotency-Key': options.idempotencyKey },
    body: {
      model: options.model,
      prompt: options.prompt,
      duration: options.durationSeconds,
      resolution: options.resolution,
      aspect_ratio: options.aspectRatio,
      generate_audio: false,
      ...(options.firstFrame
        ? {
            frame_images: [
              {
                type: 'image_url',
                image_url: { url: options.firstFrame },
                frame_type: 'first_frame',
              },
            ],
          }
        : {}),
    },
    timeoutMs: REQUEST_TIMEOUT_MS,
    fetchFn: options.fetchFn,
  });
  const job = SubmittedSchema.parse(await response.json());
  return { pollingUrl: assertVideoUrl(job.polling_url) };
}

export async function getOpenRouterVideoStatus(options: {
  apiKey: string | undefined;
  pollingUrl: string;
  fetchFn?: MediaFetch;
}): Promise<VideoJobStatus> {
  const response = await openRouterMediaRequest({
    apiKey: options.apiKey,
    path: assertVideoUrl(options.pollingUrl),
    timeoutMs: REQUEST_TIMEOUT_MS,
    fetchFn: options.fetchFn,
  });
  const job = StatusSchema.parse(await response.json());
  const costUsd = job.usage?.cost ?? null;
  if (job.status === 'completed') {
    const downloadUrl = job.unsigned_urls?.[0];
    return downloadUrl
      ? { state: 'completed', downloadUrl: assertVideoUrl(downloadUrl), costUsd }
      : { state: 'failed', reason: 'The finished job has no video.', costUsd };
  }
  if (['failed', 'cancelled', 'expired'].includes(job.status)) {
    const reason = typeof job.error === 'string' ? job.error.slice(0, 240) : `Job ${job.status}.`;
    return { state: 'failed', reason, costUsd };
  }
  return { state: 'running' };
}

export async function downloadOpenRouterVideo(options: {
  apiKey: string | undefined;
  downloadUrl: string;
  fetchFn?: MediaFetch;
}): Promise<Buffer> {
  const response = await openRouterMediaRequest({
    apiKey: options.apiKey,
    path: assertVideoUrl(options.downloadUrl),
    timeoutMs: DOWNLOAD_TIMEOUT_MS,
    fetchFn: options.fetchFn,
  });
  if (!response.body) throw new OpenRouterMediaError('The video download was empty.');
  const chunks: Uint8Array[] = [];
  let size = 0;
  const reader = response.body.getReader();
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    size += value.byteLength;
    if (size > MAX_VIDEO_BYTES) {
      await reader.cancel();
      throw new OpenRouterMediaError('The video is larger than 100 MB.');
    }
    chunks.push(value);
  }
  return Buffer.concat(chunks);
}
