import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as core from '@scribe/core';

const send = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('inngest', () => ({
  EventSchemas: class {
    fromZod() {
      return this;
    }
  },
  Inngest: class {
    send = send;
  },
}));
vi.mock('@scribe/core', async (importOriginal) => ({
  ...(await importOriginal<typeof core>()),
  prisma: {},
  releaseKeyword: vi.fn(async () => true),
  failArticleRegeneration: vi.fn(),
}));

const { requestArticleWork, requestRegenerationWork } = await import('./publish-events');

const keyword = { id: 'kw', term: 'savings, 2026', siteId: 's', source: null };
const request = { organizationId: 'org', from: 'dashboard' as const, instructions: 'Be brief.' };

beforeEach(() => vi.clearAllMocks());

describe('requestArticleWork', () => {
  it('sends the claimed keyword with the instructions', async () => {
    await requestArticleWork(keyword, request);
    const [event] = send.mock.calls[0] ?? [];
    expect(core.KeywordClaimedDataSchema.parse(event.data)).toMatchObject({
      keywordId: 'kw',
      term: 'savings, 2026',
      instructions: 'Be brief.',
    });
    expect(core.releaseKeyword).not.toHaveBeenCalled();
  });

  it('gives the keyword back when the worker cannot be reached', async () => {
    send.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(requestArticleWork(keyword, request)).rejects.toBeInstanceOf(core.UserFacingError);
    expect(core.releaseKeyword).toHaveBeenCalledWith({}, 'kw', 'QUEUED', 'org');
  });
});

describe('requestRegenerationWork', () => {
  it('does not leave the article waiting when the worker cannot be reached', async () => {
    const actor = { id: 'u', role: 'EDITOR' as const, organizationId: 'org' };
    send.mockRejectedValueOnce(new Error('ECONNREFUSED'));
    await expect(requestRegenerationWork(actor, { articleId: 'a' })).rejects.toBeInstanceOf(
      core.UserFacingError,
    );
    expect(core.failArticleRegeneration).toHaveBeenCalledWith({}, actor, 'a', expect.any(String));
  });
});
