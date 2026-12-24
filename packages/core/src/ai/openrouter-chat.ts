import { z } from 'zod';
import { mapOpenRouterUsage, type LlmUsage } from '../cost/usage';
import { UserFacingError } from '../domain/user-facing-error';
import { logger } from '../observability/logger';

/**
 * Minimal OpenRouter chat-completions helper, shared by features that need a
 * one-shot completion (topic relevance scoring, web-search discovery). Fetch is
 * injectable so callers stay testable with mocks. Supports the OpenRouter web
 * plugin for grounded, recent results.
 */
const OPENROUTER_CHAT_URL = 'https://openrouter.ai/api/v1/chat/completions';

/** OpenRouter returns token usage alongside the completion; capture it for cost accounting. */
const UsageRawSchema = z
  .object({
    prompt_tokens: z.number().nullable().optional(),
    completion_tokens: z.number().nullable().optional(),
    cost: z.number().nullable().optional(),
    prompt_tokens_details: z
      .object({ cached_tokens: z.number().nullable().optional() })
      .nullable()
      .optional(),
  })
  .nullable()
  .optional();

/** For work in the background. Anything a person waits for needs PAGE_TIMEOUT_MS or less. */
const DEFAULT_TIMEOUT_MS = 170_000;

/**
 * Cloudflare drops a page request after 125 s and shows its own error page.
 * Stopping before that lets the person read what happened.
 */
export const PAGE_TIMEOUT_MS = 110_000;

interface HttpResponseLike {
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type ChatFetch = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    signal?: AbortSignal;
  },
) => Promise<HttpResponseLike>;

const ProviderErrorSchema = z.object({
  code: z.union([z.number(), z.string()]).nullish(),
  message: z.string().nullish(),
  metadata: z.record(z.unknown()).nullish(),
});
type ProviderError = z.infer<typeof ProviderErrorSchema>;

/** A failure that starts mid-answer still arrives with HTTP 200, as `error` on the body or choice. */
const ChatResponseSchema = z.object({
  choices: z
    .array(
      z.object({
        message: z
          .object({ content: z.string().nullish(), refusal: z.string().nullish() })
          .nullish(),
        finish_reason: z.string().nullish(),
        error: ProviderErrorSchema.nullish(),
      }),
    )
    .nullish(),
  usage: UsageRawSchema,
  error: ProviderErrorSchema.nullish(),
});

export interface OpenRouterChatResult {
  content: string;
  usage: LlmUsage;
}

export const LOW_BALANCE_MESSAGE =
  'Your OpenRouter balance is too low for this request. Add credits at openrouter.ai, then try again.';

export const NO_API_KEY_MESSAGE = 'Save an OpenRouter API key in Settings first.';

/** What went wrong, so callers can tell when to retry, wait or ask a person. */
export type AiFailure =
  /** The key, the credit or the chosen model. Every call fails until a person fixes it. */
  | 'setup'
  /** Busy or unreachable. The same call can work later. */
  | 'temporary'
  /** We stopped waiting. OpenRouter may still have charged for the answer. */
  | 'timeout'
  /** The provider's content rules said no. */
  | 'refused'
  /** The answer hit the length limit. The same call would hit it again. */
  | 'truncated'
  /** An answer came back, but not in the shape we asked for. */
  | 'rejected'
  /** Any other request OpenRouter turned down. */
  | 'request';

/** Its message is for the person using the dashboard; provider details go in `cause`. */
export class OpenRouterChatError extends UserFacingError {
  constructor(
    message: string,
    readonly failure: AiFailure = 'request',
    options?: ErrorOptions,
  ) {
    super(message, options);
    this.name = 'OpenRouterChatError';
  }
}

export interface OpenRouterChatMessage {
  role: 'system' | 'user' | 'assistant';
  content: string;
}

export interface OpenRouterChatRequest {
  apiKey?: string;
  model: string;
  messages: OpenRouterChatMessage[];
  responseFormat?: { type: 'json_object' };
  /** e.g. [{ id: 'web', max_results: 5 }] to enable grounded web search. */
  plugins?: Array<Record<string, unknown>>;
  temperature?: number;
  /**
   * Cap on the answer. OpenRouter reserves credit for the longest possible
   * answer, so without a cap a small balance is refused even for a short one.
   */
  maxTokens?: number;
  /**
   * How much of `maxTokens` a reasoning model may spend thinking: 'low' is about
   * a fifth. Left out, models pick their own, often half or more. Models that do
   * not reason ignore it.
   */
  reasoningEffort?: 'low' | 'medium';
  timeoutMs?: number;
  fetchFn?: ChatFetch;
}

const CONTENT_RULE_ERRORS = ['content_policy_violation', 'refusal'];

function providerFailure(
  status: number,
  error: ProviderError | null | undefined,
  model: string,
): OpenRouterChatError {
  const detail = error?.message?.slice(0, 240) ?? '';
  const metadata = error?.metadata ?? {};
  const fail = (failure: AiFailure, message: string) => {
    logger.warn({ status, failure, model, detail }, 'OpenRouter call failed');
    return new OpenRouterChatError(message, failure, { cause: new Error(`${status} ${detail}`) });
  };

  if (status === 401) {
    return fail('setup', 'OpenRouter did not accept the API key. Save a valid key in Settings.');
  }
  // This one clears by itself once the calls already running are done.
  if (status === 402 && metadata.limit_source !== 'openrouter_in_flight_budget') {
    return fail('setup', LOW_BALANCE_MESSAGE);
  }
  if (status === 403) {
    const contentRules =
      'reasons' in metadata ||
      'patterns' in metadata ||
      CONTENT_RULE_ERRORS.includes(String(metadata.error_type));
    return contentRules
      ? fail('refused', 'The AI provider refused this topic because of its content rules.')
      : fail(
          'setup',
          'OpenRouter blocked the API key. Check its permissions and spending limit at openrouter.ai.',
        );
  }
  if (status === 404 || (status === 400 && /not a valid model/i.test(detail))) {
    return fail('setup', `OpenRouter cannot run ${model}. Pick another model in Settings.`);
  }
  if (status === 402 || status === 408 || status === 429 || status >= 500) {
    return fail('temporary', 'OpenRouter is busy or not responding. Try again in a few minutes.');
  }
  return fail('request', `OpenRouter could not process this request (error ${status}).`);
}

interface Completion {
  content: string | null;
  finishReason: string | null;
  usage: LlmUsage;
}

/** One request. Throws when OpenRouter failed; an unusable answer is the caller's to judge. */
async function requestCompletion({
  apiKey,
  model,
  messages,
  responseFormat,
  plugins,
  temperature = 0.2,
  maxTokens,
  reasoningEffort,
  timeoutMs = DEFAULT_TIMEOUT_MS,
  fetchFn = fetch,
}: OpenRouterChatRequest): Promise<Completion> {
  if (!apiKey) {
    throw new OpenRouterChatError(NO_API_KEY_MESSAGE, 'setup');
  }
  const body: Record<string, unknown> = { model, messages, temperature };
  if (responseFormat) body.response_format = responseFormat;
  if (plugins) body.plugins = plugins;
  if (maxTokens) body.max_tokens = maxTokens;
  if (reasoningEffort) body.reasoning = { effort: reasoningEffort };

  let status: number;
  let payload: unknown;
  try {
    const res = await fetchFn(OPENROUTER_CHAT_URL, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${apiKey}`,
        'Content-Type': 'application/json',
        Accept: 'application/json',
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(timeoutMs),
    });
    status = res.status;
    payload = res.ok ? await res.json() : parseErrorBody(await res.text());
  } catch (cause) {
    if (cause instanceof Error && cause.name === 'TimeoutError') {
      throw new OpenRouterChatError(
        'The AI took too long to answer, so we stopped waiting. Try again, or pick a faster model in Settings.',
        'timeout',
        { cause },
      );
    }
    throw new OpenRouterChatError(
      'Could not reach OpenRouter. Try again in a few minutes.',
      'temporary',
      { cause },
    );
  }

  const parsed = ChatResponseSchema.safeParse(payload);
  const choice = parsed.data?.choices?.[0];
  const error = parsed.data?.error ?? choice?.error;
  if (status >= 400) throw providerFailure(status, error, model);
  if (error || !choice) throw providerFailure(Number(error?.code) || 502, error, model);

  const refused = Boolean(choice.message?.refusal) || choice.finish_reason === 'content_filter';
  return {
    content: choice.message?.content || null,
    finishReason: refused ? 'content_filter' : (choice.finish_reason ?? null),
    usage: mapOpenRouterUsage(parsed.data?.usage),
  };
}

function parseErrorBody(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return { error: { message: text } };
  }
}

function emptyAnswer(finishReason: string | null): OpenRouterChatError {
  if (finishReason === 'content_filter') {
    return new OpenRouterChatError(
      'The AI provider refused this topic because of its content rules.',
      'refused',
    );
  }
  if (finishReason === 'length') return truncatedAnswer();
  return new OpenRouterChatError('The AI sent back an empty answer. Try again.', 'rejected');
}

function truncatedAnswer(): OpenRouterChatError {
  return new OpenRouterChatError(
    'The answer was too long and got cut off. Ask for something shorter, or pick another model in Settings.',
    'truncated',
  );
}

export async function callOpenRouterChat(
  request: OpenRouterChatRequest,
): Promise<OpenRouterChatResult> {
  const { content, finishReason, usage } = await requestCompletion(request);
  if (!content) throw emptyAnswer(finishReason);
  return { content, usage };
}

/**
 * Ask for one JSON answer and check its shape. `onUsage` runs as soon as the
 * answer is in, before it is checked: an unusable answer is charged like a good
 * one, and the budget has to see it.
 */
export async function completeOpenRouterJson<Schema extends z.ZodTypeAny>({
  schema,
  onUsage,
  ...request
}: Omit<OpenRouterChatRequest, 'responseFormat'> & {
  schema: Schema;
  onUsage?: (usage: LlmUsage) => void | Promise<void>;
}): Promise<z.output<Schema>> {
  const { content, finishReason, usage } = await requestCompletion({
    ...request,
    responseFormat: { type: 'json_object' },
  });
  await onUsage?.(usage);

  if (!content) throw emptyAnswer(finishReason);
  if (finishReason === 'length') throw truncatedAnswer();
  try {
    return schema.parse(extractJson(content)) as z.output<Schema>;
  } catch (cause) {
    logger.warn(
      {
        model: request.model,
        issues:
          cause instanceof z.ZodError
            ? cause.issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`)
            : ['not JSON'],
      },
      'AI answer rejected',
    );
    throw new OpenRouterChatError(
      'The AI answer was not usable. Try again, or pick another model in Settings.',
      'rejected',
      { cause },
    );
  }
}

/** Parse a JSON value from model output (raw, fenced, or embedded). Throws on failure. */
export function extractJson(text: string): unknown {
  const trimmed = text.trim();
  const tryParse = (s: string): unknown | undefined => {
    try {
      return JSON.parse(s);
    } catch {
      return undefined;
    }
  };

  const direct = tryParse(trimmed);
  if (direct !== undefined) return direct;

  const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
  if (fenced?.[1]) {
    const parsed = tryParse(fenced[1].trim());
    if (parsed !== undefined) return parsed;
  }

  // Fall back to the widest object or array span, whichever starts first: the
  // other one is inside it. A fenced article that has a code fence of its own
  // also ends up here, because the match above stops at the inner fence.
  const spans: Array<[string, string]> = [
    ['{', '}'],
    ['[', ']'],
  ];
  spans.sort(([a], [b]) => trimmed.indexOf(a) - trimmed.indexOf(b));
  for (const [open, close] of spans) {
    const first = trimmed.indexOf(open);
    const last = trimmed.lastIndexOf(close);
    if (first >= 0 && last > first) {
      const parsed = tryParse(trimmed.slice(first, last + 1));
      if (parsed !== undefined) return parsed;
    }
  }
  throw new OpenRouterChatError('Model did not return parseable JSON.', 'rejected');
}
