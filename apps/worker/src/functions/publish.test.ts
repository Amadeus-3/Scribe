import { beforeEach, describe, expect, it, vi } from 'vitest';
import { NonRetriableError } from 'inngest';
import type * as Core from '@scribe/core';
import { ArticlePublishError, publishArticleToCms } from '@scribe/core';
import { publishOnApproval } from './publish';

vi.mock('@scribe/core', async (importOriginal) => ({
  ...(await importOriginal<typeof Core>()),
  publishArticleToCms: vi.fn(),
}));
vi.mock('./tenant', () => ({ eventTenant: vi.fn() }));

const publish = vi.mocked(publishArticleToCms);

const data = {
  articleId: 'art_1',
  siteId: 'site_1',
  actorId: 'user_1',
  reviewId: 'rev_1',
  version: 3,
  approvedAt: '2026-12-24T10:00:00.000Z',
};

/** Runs the handler the way Inngest would, without an Inngest server. */
function run(): Promise<unknown> {
  const { fn } = publishOnApproval as unknown as {
    fn: (context: unknown) => Promise<unknown>;
  };
  return fn({
    event: { data },
    step: { run: (_id: string, step: () => Promise<unknown>) => step() },
  });
}

describe('publish-run', () => {
  beforeEach(() => {
    publish.mockReset();
  });

  it('passes on the version that was approved', async () => {
    publish.mockResolvedValue({ id: 'art_1', status: 'PUBLISHED' } as never);
    await run();
    expect(publish).toHaveBeenCalledWith(expect.anything(), { id: 'user_1' }, 'art_1', {
      approval: { origin: 'approval_event', reviewId: 'rev_1', version: 3 },
    });
  });

  it('gives up at once on a refusal, and retries an outage', async () => {
    publish.mockRejectedValue(new ArticlePublishError('changed', { permanent: true }));
    await expect(run()).rejects.toBeInstanceOf(NonRetriableError);

    publish.mockRejectedValue(new ArticlePublishError('Strapi is down'));
    const outage = await run().catch((e: unknown) => e);
    expect(outage).toBeInstanceOf(ArticlePublishError);
  });
});
