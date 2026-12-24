import { afterEach, describe, expect, it, vi } from 'vitest';
import { fetchWithin } from './fetch-within';

/** A server that never answers, like fetch: it only ends when it is aborted. */
const silent = vi.fn(
  (_input: unknown, init?: RequestInit) =>
    new Promise<Response>((_resolve, reject) => {
      const { signal } = init ?? {};
      if (signal?.aborted) reject(signal.reason);
      signal?.addEventListener('abort', () => reject(signal.reason));
    }),
);

afterEach(() => vi.unstubAllGlobals());

describe('fetchWithin', () => {
  it('ends every request at the same moment, whatever its own limit is', async () => {
    vi.stubGlobal('fetch', silent);
    const limited = fetchWithin(50);
    const own = AbortSignal.timeout(60_000);
    await expect(limited('https://a.test', { signal: own })).rejects.toMatchObject({
      name: 'TimeoutError',
    });
    // The time is shared, so a later request does not get a fresh allowance.
    await expect(limited('https://b.test')).rejects.toMatchObject({ name: 'TimeoutError' });
  });

  it('keeps the limit a request brings along', async () => {
    vi.stubGlobal('fetch', silent);
    const own = AbortSignal.timeout(20);
    const error: unknown = await fetchWithin(60_000)('https://a.test', { signal: own }).catch(
      (reason: unknown) => reason,
    );
    expect(own.aborted).toBe(true);
    expect(error).toBe(own.reason);
  });
});
