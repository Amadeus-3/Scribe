import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import type { Actor } from '../auth/authorize';
import { systemActorFor } from '../auth/system-actor';
import { encryptSecret } from '../crypto/encryption';
import {
  ArticleApprovalBlockedError,
  approveReviewedArticle,
  findNextArticleToReview,
  getArticlePublishStatus,
  updateArticleDraft,
  type UpdateArticleDraftInput,
} from './article-service';

const db = getTestPrisma();

const BODY = '# Body\n\nFirst paragraph.\n\nSecond paragraph.';

let admin: Actor;
let editor: Actor;
let viewer: Actor;
let siteId: string;
let articleId: string;

const strapi = (publicationStatus?: 'PUBLISHED' | 'DRAFT') =>
  encryptSecret(
    JSON.stringify({
      cmsType: 'STRAPI',
      apiToken: 't',
      collectionApiId: 'articles',
      ...(publicationStatus ? { publicationStatus } : {}),
    }),
  );

const onScreen = (overrides: Partial<UpdateArticleDraftInput> = {}): UpdateArticleDraftInput => ({
  title: 'A Title',
  slug: 'a-title',
  metaDescription: 'Meta',
  contentMarkdown: BODY,
  ...overrides,
});

async function createArticle(term: string, createdAt?: Date): Promise<string> {
  const keyword = await db.keyword.create({ data: { siteId, term, status: 'DONE' } });
  const article = await db.article.create({
    data: {
      siteId,
      keywordId: keyword.id,
      title: 'A Title',
      slug: 'a-title',
      metaDescription: 'Meta',
      contentMarkdown: BODY,
      contentHtml: '<h1>Body</h1>',
      status: 'PENDING_REVIEW',
      currentVersion: 1,
      ...(createdAt ? { createdAt } : {}),
    },
  });
  return article.id;
}

const load = () => db.article.findUniqueOrThrow({ where: { id: articleId } });

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
  const a = (await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' })).user;
  const e = (await createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' })).user;
  const v = (await createTestUser(db, { email: 'viewer@test.local', role: 'VIEWER' })).user;
  admin = { id: a.id, role: 'ADMIN', organizationId: a.organizationId };
  editor = { id: e.id, role: 'EDITOR', organizationId: e.organizationId };
  viewer = { id: v.id, role: 'VIEWER', organizationId: v.organizationId };
  const brand = await createTestBrand(db);
  const site = await db.site.create({
    data: {
      brandId: brand.id,
      name: 'Blog',
      baseUrl: 'https://blog.example.com',
      cmsType: 'STRAPI',
      cmsCredentialsEnc: strapi('DRAFT'),
    },
  });
  siteId = site.id;
  articleId = await createArticle('first', new Date('2026-01-01'));
});

describe('approveReviewedArticle', () => {
  it('saves unsaved edits and signs that version', async () => {
    const emit = vi.fn().mockResolvedValue(undefined);
    const result = await approveReviewedArticle(
      db,
      admin,
      articleId,
      { expectedVersion: 1, expectedMode: 'draft', edits: onScreen({ title: 'Edited title' }) },
      { emit },
    );

    expect(result.publish).toBe('queued');
    await expect(load()).resolves.toMatchObject({
      title: 'Edited title',
      status: 'APPROVED',
      currentVersion: 2,
    });
    expect(emit).toHaveBeenCalledWith(expect.objectContaining({ articleId, version: 2 }));
  });

  it('does not invent a new version when only line endings differ', async () => {
    await approveReviewedArticle(db, admin, articleId, {
      expectedVersion: 1,
      expectedMode: 'draft',
      edits: onScreen({ contentMarkdown: BODY.replace(/\n/g, '\r\n') }),
    });
    await expect(load()).resolves.toMatchObject({ status: 'APPROVED', currentVersion: 1 });
  });

  it('refuses when the draft changed after the page loaded, and keeps both versions safe', async () => {
    await updateArticleDraft(db, editor, articleId, onScreen({ title: 'Changed elsewhere' }));
    const emit = vi.fn();

    await expect(
      approveReviewedArticle(
        db,
        admin,
        articleId,
        { expectedVersion: 1, expectedMode: 'draft', edits: onScreen({ title: 'Stale edit' }) },
        { emit },
      ),
    ).rejects.toThrow(/changed since you opened it/);

    await expect(load()).resolves.toMatchObject({
      title: 'Changed elsewhere',
      status: 'PENDING_REVIEW',
      currentVersion: 2,
    });
    expect(emit).not.toHaveBeenCalled();
    expect(await db.review.count()).toBe(0);
  });

  it('refuses when the site went from draft to live after the reviewer was told "draft"', async () => {
    await db.site.update({
      where: { id: siteId },
      data: { cmsCredentialsEnc: strapi('PUBLISHED') },
    });
    const emit = vi.fn();

    await expect(
      approveReviewedArticle(
        db,
        admin,
        articleId,
        { expectedVersion: 1, expectedMode: 'draft', edits: onScreen({ title: 'Edited' }) },
        { emit },
      ),
    ).rejects.toThrow(/publishing settings changed/);

    await expect(load()).resolves.toMatchObject({ title: 'A Title', status: 'PENDING_REVIEW' });
    expect(emit).not.toHaveBeenCalled();
  });

  it('refuses edits that add a [VERIFY] marker or blank the draft, without saving them', async () => {
    for (const edits of [
      onScreen({ contentMarkdown: `${BODY}\n\n[VERIFY: rate]` }),
      onScreen({ title: '  ' }),
    ]) {
      await expect(
        approveReviewedArticle(db, admin, articleId, {
          expectedVersion: 1,
          expectedMode: 'draft',
          edits,
        }),
      ).rejects.toBeInstanceOf(ArticleApprovalBlockedError);
    }
    await expect(load()).resolves.toMatchObject({ status: 'PENDING_REVIEW', currentVersion: 1 });
  });

  it('refuses an article that already has a decision', async () => {
    const submission = { expectedVersion: 1, expectedMode: 'draft' } as const;
    await approveReviewedArticle(db, admin, articleId, submission);
    await expect(approveReviewedArticle(db, admin, articleId, submission)).rejects.toThrow(
      /already has a decision/,
    );
    expect(await db.review.count()).toBe(1);
  });

  it('saves nothing for an actor who may not approve', async () => {
    const submission = {
      expectedVersion: 1,
      expectedMode: 'draft',
      edits: onScreen({ title: 'Sneaky' }),
    } as const;
    await expect(
      approveReviewedArticle(db, systemActorFor(admin.organizationId), articleId, submission),
    ).rejects.toThrow();
    await expect(approveReviewedArticle(db, viewer, articleId, submission)).rejects.toThrow();
    await expect(load()).resolves.toMatchObject({ title: 'A Title', status: 'PENDING_REVIEW' });
  });
});

describe('getArticlePublishStatus', () => {
  const status = () => getArticlePublishStatus(db, viewer, articleId);
  const setSite = (data: Parameters<typeof db.site.update>[0]['data']) =>
    db.site.update({ where: { id: siteId }, data });

  it('reports what the site will really do', async () => {
    await expect(status()).resolves.toMatchObject({ target: { mode: 'draft' }, phase: null });

    await setSite({ cmsCredentialsEnc: strapi('PUBLISHED') });
    await expect(status()).resolves.toMatchObject({ target: { mode: 'live' } });

    // Credentials stored before the setting existed publish live, so say so.
    await setSite({ cmsCredentialsEnc: strapi() });
    await expect(status()).resolves.toMatchObject({ target: { mode: 'live' } });

    await setSite({ status: 'PAUSED' });
    await expect(status()).resolves.toMatchObject({
      target: { mode: 'unavailable', blocker: expect.stringContaining('paused') },
    });

    await setSite({ status: 'ACTIVE', cmsCredentialsEnc: null });
    await expect(status()).resolves.toMatchObject({
      target: { mode: 'unavailable', blocker: expect.stringContaining('CMS credentials') },
    });
  });

  it('never exposes the credentials', async () => {
    const serialized = JSON.stringify(await status());
    expect(serialized).not.toContain('apiToken');
    expect(serialized).not.toContain('cmsCredentialsEnc');
  });

  it('says an editor approval is waiting for an admin instead of "sending"', async () => {
    await approveReviewedArticle(db, editor, articleId, {
      expectedVersion: 1,
      expectedMode: 'draft',
    });
    await expect(status()).resolves.toMatchObject({
      phase: 'not_sent',
      reason: expect.stringContaining('admin'),
    });
  });

  it('goes from sending to sent, or to failed with the CMS error', async () => {
    await approveReviewedArticle(db, admin, articleId, {
      expectedVersion: 1,
      expectedMode: 'draft',
    });
    await expect(status()).resolves.toMatchObject({ phase: 'sending', reason: null });

    const record = await db.publishRecord.create({
      data: {
        articleId,
        idempotencyKey: `publish:${articleId}:1`,
        status: 'failed',
        error: 'Strapi said no',
      },
    });
    await db.article.update({ where: { id: articleId }, data: { status: 'PUBLISH_FAILED' } });
    await expect(status()).resolves.toMatchObject({ phase: 'failed', reason: 'Strapi said no' });

    await db.publishRecord.update({
      where: { id: record.id },
      data: { status: 'success', error: null, url: 'https://blog.example.com/a-title' },
    });
    await db.article.update({ where: { id: articleId }, data: { status: 'PUBLISHED' } });
    await expect(status()).resolves.toMatchObject({
      phase: 'sent',
      url: 'https://blog.example.com/a-title',
    });
  });
});

describe('findNextArticleToReview', () => {
  it('walks oldest first, wraps around, and skips decided drafts', async () => {
    const second = await createArticle('second', new Date('2026-01-02'));
    const third = await createArticle('third', new Date('2026-01-03'));

    await expect(findNextArticleToReview(db, admin, articleId)).resolves.toBe(second);
    await expect(findNextArticleToReview(db, admin, third)).resolves.toBe(articleId);

    await db.article.update({ where: { id: second }, data: { status: 'CHANGES_REQUESTED' } });
    await expect(findNextArticleToReview(db, admin, articleId)).resolves.toBe(third);

    await db.article.update({ where: { id: third }, data: { status: 'REJECTED' } });
    await expect(findNextArticleToReview(db, admin, articleId)).resolves.toBeNull();
  });
});
