import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@scribe/core';

/**
 * The rules live in packages/core (settleFailedDraft and friends) and are
 * tested there. These tests cover the wiring: a failed draft must not reach the
 * handler that skips the keyword, and nothing is paid for twice.
 */
vi.mock('@scribe/core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  prisma: { $transaction: (run: (tx: unknown) => unknown) => run({}) },
  resolveEventTenant: vi.fn(async () => ({ organizationId: 'org', brandId: 'b', siteId: 's' })),
  getSettings: vi.fn(async () => ({
    autopilot_assign_taxonomy: true,
    autopilot_generate_hero_image: false,
    autopilot_generate_inline_images: false,
  })),
  getOpenRouterApiKey: vi.fn(async () => 'key'),
  holdKeywordClaim: vi.fn(async () => true),
  generateArticleDraft: vi.fn(),
  settleFailedDraft: vi.fn(),
  resumeAutopilot: vi.fn(),
  autoAssignArticleTaxonomy: vi.fn(),
  releaseKeyword: vi.fn(),
  recordKeywordSkipped: vi.fn(),
}));

const { articleAutodraft } = await import('./article-autodraft');

interface Handlers {
  fn: (context: unknown) => Promise<unknown>;
  onFailureFn: (context: unknown) => Promise<unknown>;
}
// The handlers are private in the public types, so read them structurally.
const { fn, onFailureFn } = articleAutodraft as unknown as Handlers;

const data = {
  siteId: 's',
  keywordId: 'kw',
  term: 'savings, 2026',
  source: null,
  claimedAt: new Date().toISOString(),
  tickId: 'dashboard',
  instructions: 'Mention budgeting.',
};
const step = {
  run: (_id: string, work: () => unknown) => work(),
  sendEvent: vi.fn(),
};
const run = (attempt = 0) => fn({ event: { data }, step, attempt });

const article = { id: 'a1', title: 'T', wordCount: 900, seoReport: null };
const drafted = (over: { categorySlug: string | null; tagSlugs: string[] }) =>
  vi.mocked(core.generateArticleDraft).mockResolvedValue({
    ...article,
    ...over,
  } as unknown as core.ArticleDTO);

beforeEach(() => vi.clearAllMocks());

describe('articleAutodraft', () => {
  it('passes on what the person typed, and the claimed keyword itself', async () => {
    drafted({ categorySlug: 'guides', tagSlugs: [] });
    await run();
    expect(core.generateArticleDraft).toHaveBeenCalledWith(
      expect.anything(),
      expect.anything(),
      expect.objectContaining({ keywordId: 'kw', instructions: 'Mention budgeting.' }),
      expect.objectContaining({ apiKey: 'key' }),
    );
    expect(core.resumeAutopilot).toHaveBeenCalledOnce();
  });

  it('pays for categories only when the writer chose none', async () => {
    drafted({ categorySlug: 'guides', tagSlugs: [] });
    await run();
    expect(core.autoAssignArticleTaxonomy).not.toHaveBeenCalled();
    drafted({ categorySlug: null, tagSlugs: [] });
    await run();
    expect(core.autoAssignArticleTaxonomy).toHaveBeenCalledOnce();
  });

  it('retries only while that can help, then fails for good with the reason', async () => {
    const error = new Error('boom');
    vi.mocked(core.generateArticleDraft).mockRejectedValue(error);
    vi.mocked(core.settleFailedDraft).mockResolvedValueOnce({ retry: true });
    await expect(run(0)).rejects.toBe(error);
    vi.mocked(core.settleFailedDraft).mockResolvedValueOnce({ retry: false, reason: 'No credit.' });
    await expect(run(1)).rejects.toMatchObject({
      name: 'NonRetriableError',
      message: 'No credit.',
    });
    expect(core.settleFailedDraft).toHaveBeenLastCalledWith(expect.anything(), expect.anything(), {
      keywordId: 'kw',
      error,
      attempt: 1,
    });
    expect(step.sendEvent).not.toHaveBeenCalled();
  });

  it('writes nothing when the claim is gone', async () => {
    vi.mocked(core.holdKeywordClaim).mockResolvedValueOnce(false);
    await expect(run()).resolves.toHaveProperty('stopped');
    expect(core.generateArticleDraft).not.toHaveBeenCalled();
  });

  it('after a crash, reports a skip only if the keyword was still claimed', async () => {
    const event = { data: { event: { data }, error: { message: 'crash' } } };
    vi.mocked(core.releaseKeyword).mockResolvedValueOnce(false);
    await onFailureFn({ event });
    expect(core.recordKeywordSkipped).not.toHaveBeenCalled();
    vi.mocked(core.releaseKeyword).mockResolvedValueOnce(true);
    await onFailureFn({ event });
    expect(core.recordKeywordSkipped).toHaveBeenCalledOnce();
  });
});
