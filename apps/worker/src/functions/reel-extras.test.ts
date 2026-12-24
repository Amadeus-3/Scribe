import { describe, expect, it, vi } from 'vitest';
import { OpenRouterMediaError } from '@scribe/core';
import { ASSET_GENERATE_CONFIG, optionalExtra } from './asset-generate';

const busy = () => Promise.reject(new OpenRouterMediaError('busy', 503));

describe('optionalExtra', () => {
  it('asks for another try while one is left and it could help', async () => {
    await expect(optionalExtra('clips', [], busy, { canRetry: true })).rejects.toThrow('busy');
  });

  it('goes on without the extra on the last try, or when trying again is pointless', async () => {
    await expect(optionalExtra('clips', [], busy, { canRetry: false })).resolves.toEqual([]);
    const refused = () => Promise.reject(new OpenRouterMediaError('no credit', 402));
    await expect(optionalExtra('clips', [], refused, { canRetry: true })).resolves.toEqual([]);
  });

  it('never repeats a call that could be billed twice', async () => {
    const run = vi.fn(busy);
    await expect(optionalExtra('music', null, run)).resolves.toBeNull();
    expect(run).toHaveBeenCalledTimes(1);
  });
});

describe('asset-generate', () => {
  it('runs one job per asset at a time, so a second click cannot buy things twice', () => {
    expect(ASSET_GENERATE_CONFIG.concurrency).toContainEqual({
      key: 'event.data.assetId',
      limit: 1,
    });
  });
});
