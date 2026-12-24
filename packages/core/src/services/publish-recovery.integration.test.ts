import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import type { Actor } from '../auth/authorize';
import { encryptSecret } from '../crypto/encryption';
import { approveArticle, publishArticleToCms } from './article-service';
import { recoverStuckPublishes } from './publish-recovery';

const db = getTestPrisma();
const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000);

let admin: Actor;
let siteId: string;

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());

beforeEach(async () => {
  await truncateAll(db);
  const { user } = await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' });
  admin = { id: user.id, role: 'ADMIN', organizationId: user.organizationId };
  const brand = await createTestBrand(db);
  const site = await db.site.create({
    data: {
      brandId: brand.id,
      name: 'Blog',
      baseUrl: 'https://blog.example.com',
      cmsType: 'STRAPI',
      cmsCredentialsEnc: encryptSecret(
        JSON.stringify({ cmsType: 'STRAPI', apiToken: 't', collectionApiId: 'articles' }),
      ),
    },
  });
  siteId = site.id;
});

/** An article whose worker died after claiming the publish, `minutes` ago. */
async function stuckArticle(term: string, minutes: number): Promise<string> {
  const keyword = await db.keyword.create({ data: { siteId, term, status: 'DONE' } });
  const { id } = await db.article.create({
    data: {
      siteId,
      keywordId: keyword.id,
      title: term,
      slug: term,
      contentMarkdown: '# Body',
      status: 'PENDING_REVIEW',
    },
  });
  const { article } = await approveArticle(db, admin, id);
  await db.publishRecord.create({
    data: {
      articleId: id,
      idempotencyKey: `publish:${id}:${article.currentVersion}`,
      status: 'pending',
    },
  });
  await db.article.update({
    where: { id },
    data: { status: 'PUBLISHING', updatedAt: minutesAgo(minutes) },
  });
  return id;
}

describe('recoverStuckPublishes', () => {
  it('marks an abandoned publish as failed, says why, and audits it', async () => {
    const stuck = await stuckArticle('stuck', 16);
    const running = await stuckArticle('running', 5);
    const fetchSpy = vi.spyOn(globalThis, 'fetch');

    await expect(recoverStuckPublishes(db)).resolves.toEqual([stuck]);

    // It only ever records a failure: nothing may leave without a person.
    expect(fetchSpy).not.toHaveBeenCalled();
    fetchSpy.mockRestore();
    await expect(db.article.findUniqueOrThrow({ where: { id: stuck } })).resolves.toMatchObject({
      status: 'PUBLISH_FAILED',
    });
    await expect(
      db.publishRecord.findFirstOrThrow({ where: { articleId: stuck } }),
    ).resolves.toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/stopped before it finished/),
    });
    const audit = await db.auditLog.findMany({ where: { action: 'article.publishFailed' } });
    expect(audit).toHaveLength(1);
    expect(audit[0]).toMatchObject({
      entityId: stuck,
      actorId: null,
      actorType: 'system',
      organizationId: admin.organizationId,
    });

    // One that is still within its time is left alone.
    await expect(db.article.findUniqueOrThrow({ where: { id: running } })).resolves.toMatchObject({
      status: 'PUBLISHING',
    });
    await expect(recoverStuckPublishes(db)).resolves.toEqual([]);
  });

  it('leaves the article ready for a person to try again', async () => {
    const stuck = await stuckArticle('stuck', 20);
    await recoverStuckPublishes(db);

    const fetchFn = vi.fn(async (_url: string, init?: { method?: string }) =>
      Response.json({ data: init?.method === undefined ? [] : { documentId: 'doc_1' } }),
    );
    await expect(
      publishArticleToCms(db, { id: admin.id }, stuck, { fetchFn }),
    ).resolves.toMatchObject({ status: 'PUBLISHED' });
  });
});
