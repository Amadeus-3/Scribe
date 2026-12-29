import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@scribe/core';

const ACTOR = { id: 'u', role: 'ADMIN' as const, organizationId: 'org' };

vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }));
vi.mock('next/navigation', () => ({
  redirect: vi.fn((to: string) => {
    throw Object.assign(new Error('NEXT_REDIRECT'), { to });
  }),
  unstable_rethrow: (e: unknown) => {
    if (e instanceof Error && e.message === 'NEXT_REDIRECT') throw e;
  },
}));
vi.mock('@/lib/session', () => ({ requireActor: async () => ACTOR }));
vi.mock('./publish-events', () => ({
  requestArticleWork: vi.fn(),
  requestCampaignWork: vi.fn(),
}));
vi.mock('@scribe/core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  prisma: {},
  getOpenRouterApiKey: vi.fn(async () => 'key'),
  suggestCampaignIdeas: vi.fn(),
  createCampaignFromIdea: vi.fn(),
  markCampaignFailed: vi.fn(),
}));

const { requestArticleWork, requestCampaignWork } = await import('./publish-events');
const { createCampaignFromIdeaAction, suggestCampaignIdeasAction } =
  await import('./campaign-idea-actions');

const keyword = { id: 'kw', term: 'sinking funds', siteId: 's', source: null };
const create = () => createCampaignFromIdeaAction({ ok: false }, new FormData());

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(core.createCampaignFromIdea).mockResolvedValue({
    campaign: { id: 'c1', brandId: 'b' },
    articles: [keyword],
  } as unknown as Awaited<ReturnType<typeof core.createCampaignFromIdea>>);
});

describe('suggestCampaignIdeasAction', () => {
  it('says why when the AI gives no usable answer', async () => {
    vi.mocked(core.suggestCampaignIdeas).mockRejectedValue(
      new core.OpenRouterChatError('The AI took too long to answer.', 'timeout'),
    );
    expect(await suggestCampaignIdeasAction({ ok: false }, new FormData())).toEqual({
      ok: false,
      error: 'The AI took too long to answer.',
    });
  });
});

describe('createCampaignFromIdeaAction', () => {
  it('starts the writing and opens the campaign', async () => {
    await expect(create()).rejects.toMatchObject({ to: '/campaigns/c1' });
    expect(requestCampaignWork).toHaveBeenCalledWith({
      organizationId: 'org',
      brandId: 'b',
      campaignId: 'c1',
      actorId: 'u',
    });
    expect(requestArticleWork).toHaveBeenCalledWith(keyword, {
      organizationId: 'org',
      from: 'dashboard',
    });
    expect(core.markCampaignFailed).not.toHaveBeenCalled();
  });

  it('opens the campaign with the reason when the worker cannot be reached', async () => {
    const down = new core.UserFacingError('The background worker could not be reached.');
    vi.mocked(requestCampaignWork).mockRejectedValue(down);
    vi.mocked(requestArticleWork).mockRejectedValue(down);
    // The campaign exists by now, so staying on the idea would be a dead end.
    await expect(create()).rejects.toMatchObject({ to: '/campaigns/c1' });
    expect(requestArticleWork).toHaveBeenCalledTimes(1);
    expect(core.markCampaignFailed).toHaveBeenCalledWith({}, ACTOR, 'c1', expect.any(String));
  });

  it('stays on the idea when it cannot be created', async () => {
    vi.mocked(core.createCampaignFromIdea).mockRejectedValue(
      new core.UserFacingError('“X”: An article already exists for this keyword.'),
    );
    expect(await create()).toMatchObject({ ok: false, error: expect.stringContaining('“X”') });
    expect(requestCampaignWork).not.toHaveBeenCalled();
  });
});
