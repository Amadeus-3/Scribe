import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@scribe/core';

/** Wiring only: what is saved, refused and recorded is tested in packages/core. */
vi.mock('@scribe/core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  prisma: {},
  resolveEventTenant: vi.fn(async () => ({ organizationId: 'org', brandId: 'b', siteId: 's' })),
  getOpenRouterApiKey: vi.fn(async () => 'key'),
  getArticleRegeneration: vi.fn(async () => ({ state: 'running' })),
  regenerateArticleDraft: vi.fn(async () => ({ currentVersion: 2 })),
  failArticleRegeneration: vi.fn(),
}));

const { articleRegenerate } = await import('./article-regenerate');

interface Handlers {
  fn: (context: unknown) => Promise<unknown>;
}
// The handler is private in the public types, so read it structurally.
const { fn } = articleRegenerate as unknown as Handlers;
const step = { run: (_id: string, work: () => unknown) => work() };
const run = (attempt = 0) =>
  fn({ event: { data: { articleId: 'a', comments: 'Shorter.' } }, step, attempt });

beforeEach(() => vi.clearAllMocks());

describe('articleRegenerate', () => {
  it('rewrites as the system actor of the article organisation, with the comments', async () => {
    await expect(run()).resolves.toEqual({ articleId: 'a', version: 2 });
    expect(core.regenerateArticleDraft).toHaveBeenCalledWith(
      {},
      core.systemActorFor('org'),
      'a',
      { comments: 'Shorter.' },
      expect.objectContaining({ apiKey: 'key' }),
    );
  });

  it('pays for nothing when no rewrite is waiting', async () => {
    vi.mocked(core.getArticleRegeneration).mockResolvedValueOnce({ state: 'idle' });
    await expect(run()).resolves.toHaveProperty('stopped');
    expect(core.regenerateArticleDraft).not.toHaveBeenCalled();
  });

  it('retries an outage, and records the reason once trying again cannot help', async () => {
    const busy = new core.OpenRouterChatError('Busy.', 'temporary');
    vi.mocked(core.regenerateArticleDraft).mockRejectedValue(busy);
    await expect(run(0)).rejects.toBe(busy);
    expect(core.failArticleRegeneration).not.toHaveBeenCalled();

    await expect(run(2)).rejects.toMatchObject({ name: 'NonRetriableError', message: 'Busy.' });
    expect(core.failArticleRegeneration).toHaveBeenCalledWith(
      {},
      core.systemActorFor('org'),
      'a',
      'Busy.',
    );

    // Technical errors stay in the log.
    vi.mocked(core.regenerateArticleDraft).mockRejectedValue(new Error('P2002 at article.update'));
    await expect(run(2)).rejects.toMatchObject({ message: expect.stringMatching(/went wrong/) });
  });
});
