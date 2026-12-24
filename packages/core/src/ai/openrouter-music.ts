import { Buffer } from 'node:buffer';
import { z } from 'zod';
import {
  MediaUsageSchema,
  OpenRouterMediaError,
  openRouterMediaRequest,
  type MediaFetch,
} from './openrouter-http';

const MUSIC_TIMEOUT_MS = 240_000;

const MusicChunkSchema = z.object({
  error: z.object({ message: z.string().optional() }).nullish(),
  choices: z
    .array(
      z.object({
        finish_reason: z.string().nullish(),
        delta: z.object({ audio: z.object({ data: z.string().nullish() }).nullish() }).nullish(),
      }),
    )
    .nullish(),
  usage: MediaUsageSchema,
});

/** Music models only answer as a stream, so the track is collected chunk by chunk. */
export async function generateOpenRouterMusic(options: {
  apiKey: string | undefined;
  model: string;
  prompt: string;
  fetchFn?: MediaFetch;
}): Promise<{ audio: Buffer; costUsd: number | null }> {
  const response = await openRouterMediaRequest({
    apiKey: options.apiKey,
    path: '/chat/completions',
    model: options.model,
    body: {
      model: options.model,
      modalities: ['audio', 'text'],
      stream: true,
      messages: [{ role: 'user', content: options.prompt }],
    },
    timeoutMs: MUSIC_TIMEOUT_MS,
    fetchFn: options.fetchFn,
  });

  const audio: Buffer[] = [];
  let costUsd: number | null = null;
  for (const line of (await response.text()).split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const payload = line.slice(5).trim();
    if (!payload || payload === '[DONE]') continue;
    const chunk = MusicChunkSchema.parse(JSON.parse(payload));
    const choice = chunk.choices?.[0];
    if (chunk.error || choice?.finish_reason === 'error') {
      throw new OpenRouterMediaError(
        `Music generation failed: ${chunk.error?.message ?? 'the model stopped early'}`,
      );
    }
    // Each chunk is padded base64 of its own: joining the text first corrupts it.
    if (choice?.delta?.audio?.data) audio.push(Buffer.from(choice.delta.audio.data, 'base64'));
    costUsd = chunk.usage?.cost ?? costUsd;
  }
  if (audio.length === 0) throw new OpenRouterMediaError('The music model returned no audio.');
  return { audio: Buffer.concat(audio), costUsd };
}
