import { z } from 'zod';
import { LOW_BALANCE_MESSAGE } from './openrouter-chat';

/**
 * Shared plumbing for OpenRouter's image, speech, music and video endpoints:
 * one key, one set of error messages, a timeout on every call, and no
 * redirects, so the key can never follow one to another host.
 */
const OPENROUTER_API_URL = 'https://openrouter.ai/api/v1';

export type MediaFetch = typeof fetch;

/** The part of `usage` every media response shares. */
export const MediaUsageSchema = z
  .object({
    prompt_tokens: z.number().nullish(),
    completion_tokens: z.number().nullish(),
    cost: z.number().nonnegative().nullish(),
  })
  .nullish();

export class OpenRouterMediaError extends Error {
  constructor(
    message: string,
    /** HTTP status, when OpenRouter answered at all. */
    readonly status?: number,
  ) {
    super(message);
    this.name = 'OpenRouterMediaError';
  }
}

/** True when the same request may work a moment later: busy, down, or no answer. */
export function isTemporaryMediaError(err: unknown): boolean {
  if (err instanceof OpenRouterMediaError) {
    const { status } = err;
    return (
      status !== undefined && (status === 408 || status === 409 || status === 429 || status >= 500)
    );
  }
  // What `fetch` throws on a dropped connection, and on our own time limit.
  return err instanceof TypeError || (err instanceof Error && err.name === 'TimeoutError');
}

export async function openRouterMediaRequest(options: {
  apiKey: string | undefined;
  /** Path under /api/v1, or a full URL the caller has already checked. */
  path: string;
  model?: string;
  body?: unknown;
  headers?: Record<string, string>;
  timeoutMs: number;
  fetchFn?: MediaFetch;
}): Promise<Response> {
  const { apiKey, path, model, body, timeoutMs, fetchFn = fetch } = options;
  if (!apiKey) throw new OpenRouterMediaError('Save an OpenRouter API key in Settings first.');

  const response = await fetchFn(path.startsWith('https://') ? path : OPENROUTER_API_URL + path, {
    method: body === undefined ? 'GET' : 'POST',
    headers: {
      Authorization: `Bearer ${apiKey}`,
      ...(body === undefined ? {} : { 'Content-Type': 'application/json' }),
      ...options.headers,
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
    redirect: 'error',
    signal: AbortSignal.timeout(timeoutMs),
  });
  if (response.ok) return response;

  if (response.status === 402) throw new OpenRouterMediaError(LOW_BALANCE_MESSAGE, 402);
  if (response.status === 404 && model) {
    throw new OpenRouterMediaError(
      `OpenRouter cannot run ${model} with these settings. Pick another model in Settings.`,
      404,
    );
  }
  const detail = (await response.text()).slice(0, 240);
  throw new OpenRouterMediaError(
    `OpenRouter request failed (${response.status}): ${detail}`,
    response.status,
  );
}
