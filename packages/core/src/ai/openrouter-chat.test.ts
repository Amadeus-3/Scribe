import { describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { UserFacingError } from '../domain/user-facing-error';
import {
  LOW_BALANCE_MESSAGE,
  OpenRouterChatError,
  callOpenRouterChat,
  completeOpenRouterJson,
  extractJson,
  type AiFailure,
} from './openrouter-chat';

const reply = (body: unknown, status = 200) =>
  vi.fn(async () => ({
    ok: status < 400,
    status,
    statusText: '',
    json: async () => body,
    text: async () => (typeof body === 'string' ? body : JSON.stringify(body)),
  }));

const answer = (content: string | null, extra: Record<string, unknown> = {}) => ({
  choices: [{ message: { content }, ...extra }],
  usage: { prompt_tokens: 10, completion_tokens: 5, cost: 0.25 },
});

const schema = z.object({ title: z.string() });
const ask = (fetchFn: ReturnType<typeof reply>, onUsage = vi.fn()) =>
  completeOpenRouterJson({
    apiKey: 'k',
    model: 'some/model',
    messages: [{ role: 'user', content: 'hi' }],
    schema,
    onUsage,
    fetchFn,
  });

async function failureOf(run: Promise<unknown>): Promise<OpenRouterChatError> {
  const error = await run.then(
    () => null,
    (e: unknown) => e,
  );
  if (!(error instanceof OpenRouterChatError)) throw new Error('expected an OpenRouterChatError');
  return error;
}

describe('extractJson', () => {
  it('keeps a fenced answer whole when the article inside has its own code fence', () => {
    const article = {
      contentMarkdown: 'See [docs](x):\n```js\nrun();\n```\nDone',
      tagSlugs: ['a'],
    };
    expect(extractJson('```json\n' + JSON.stringify(article) + '\n```')).toEqual(article);
  });

  it('returns the object, not a list inside it, when there is text around the answer', () => {
    expect(extractJson('Here you go: {"inlineImages":[{"alt":"x"}]} Enjoy!')).toEqual({
      inlineImages: [{ alt: 'x' }],
    });
    expect(extractJson('Here you go: [{"alt":"x"}]')).toEqual([{ alt: 'x' }]);
  });
});

describe('completeOpenRouterJson', () => {
  it('returns the parsed answer and reports what it cost', async () => {
    const onUsage = vi.fn();
    const data = await ask(reply(answer('{"title":"A"}')), onUsage);
    expect(data).toEqual({ title: 'A' });
    expect(onUsage).toHaveBeenCalledOnce();
    expect(onUsage).toHaveBeenCalledWith(expect.objectContaining({ costUsd: 0.25 }));
  });

  it.each<[string, unknown, AiFailure]>([
    ['is not JSON', answer('Sorry, no.'), 'rejected'],
    ['has the wrong shape', answer('{"headline":"A"}'), 'rejected'],
    ['was cut off', answer('{"title":"A', { finish_reason: 'length' }), 'truncated'],
    ['spent everything on reasoning', answer(null, { finish_reason: 'length' }), 'truncated'],
    ['is empty', answer(''), 'rejected'],
    ['is a refusal', answer(null, { finish_reason: 'content_filter' }), 'refused'],
  ])('reports the cost even when the answer %s', async (_name, body, failure) => {
    const onUsage = vi.fn();
    const error = await failureOf(ask(reply(body), onUsage));
    expect(error.failure).toBe(failure);
    expect(onUsage).toHaveBeenCalledOnce();
  });

  it('explains a wrong answer in plain words, not validation output', async () => {
    const error = await failureOf(ask(reply(answer('{"headline":"A"}'))));
    expect(error).toBeInstanceOf(UserFacingError);
    expect(error.message).not.toMatch(/required|invalid_type|title/i);
  });

  it('surfaces an error that arrives with HTTP 200', async () => {
    const onUsage = vi.fn();
    const top = await failureOf(
      ask(reply({ error: { code: 402, message: 'Insufficient credits' } }), onUsage),
    );
    expect(top).toMatchObject({ failure: 'setup', message: LOW_BALANCE_MESSAGE });
    const inChoice = await failureOf(
      ask(
        reply({
          choices: [{ message: { content: 'par' }, error: { code: 502, message: 'upstream' } }],
        }),
        onUsage,
      ),
    );
    expect(inChoice.failure).toBe('temporary');
    expect(onUsage).not.toHaveBeenCalled();
  });

  it.each<[number, unknown, AiFailure]>([
    [401, { error: { code: 401, message: 'No auth credentials found' } }, 'setup'],
    [402, { error: { code: 402, message: 'Insufficient credits' } }, 'setup'],
    [
      402,
      { error: { code: 402, metadata: { limit_source: 'openrouter_in_flight_budget' } } },
      'temporary',
    ],
    [403, { error: { code: 403, metadata: { limit_source: 'openrouter_key_limit' } } }, 'setup'],
    [403, { error: { code: 403, metadata: { reasons: ['violence'] } } }, 'refused'],
    [403, { error: { code: 403, metadata: { error_type: 'refusal' } } }, 'refused'],
    [400, { error: { code: 400, message: 'foo/bar is not a valid model ID' } }, 'setup'],
    [404, { error: { code: 404, message: 'No endpoints found for foo/bar.' } }, 'setup'],
    [400, { error: { code: 400, message: 'context too long' } }, 'request'],
    [429, { error: { code: 429 } }, 'temporary'],
    [503, 'gateway html', 'temporary'],
  ])('sorts HTTP %i %j as %s', async (status, body, failure) => {
    expect((await failureOf(ask(reply(body, status)))).failure).toBe(failure);
  });

  it('treats a missing key as a setup problem and never calls out', async () => {
    const fetchFn = reply({});
    const error = await failureOf(
      completeOpenRouterJson({ model: 'm', messages: [], schema, fetchFn }),
    );
    expect(error.failure).toBe('setup');
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

describe('callOpenRouterChat', () => {
  it('stops waiting after the time limit', async () => {
    const fetchFn = vi.fn(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    const error = await failureOf(
      callOpenRouterChat({ apiKey: 'k', model: 'm', messages: [], timeoutMs: 5, fetchFn }),
    );
    expect(error.failure).toBe('timeout');
  });

  it('reports a network failure as temporary', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    const error = await failureOf(
      callOpenRouterChat({ apiKey: 'k', model: 'm', messages: [], fetchFn }),
    );
    expect(error.failure).toBe('temporary');
  });
});
