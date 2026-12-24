import { describe, it, expect, beforeAll, afterAll, beforeEach, vi } from 'vitest';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import type { Actor } from '../auth/authorize';
import { systemActorFor } from '../auth/system-actor';
import { HumanActorRequiredError, assertHumanPublishActor } from '../auth/human-actor';
import { IllegalArticleTransitionError } from '../domain/article-transitions';
import { ArticleApprovedDataSchema, type ArticleApprovedData } from '../pipeline/events';
import { encryptSecret } from '../crypto/encryption';
import { UserFacingError } from '../domain/user-facing-error';
import {
  approveArticle,
  generateArticleImage,
  generateArticleInlineImage,
  getArticlePublishStatus,
  getArticleWritingBrief,
  listSiteTaxonomy,
  publishArticleToCms,
  rejectArticle,
  updateArticleDraft,
  uploadArticleImage,
  uploadArticleInlineImage,
  ArticlePublishError,
} from './article-service';
import { setSiteCredentials } from './site-service';

const db = getTestPrisma();

let admin: Actor;
let editor: Actor;
let viewer: Actor;
let siteId: string;
let articleId: string;

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

/** A Strapi response good enough for publishToStrapi to succeed. */
function okFetch() {
  return vi.fn(async (url: string, init?: { method?: string }) => {
    if (init?.method === undefined || init.method === 'GET') return Response.json({ data: [] });
    if (String(url).includes('/api/upload')) {
      return {
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => JSON.stringify([{ id: 1, url: '/uploads/x.png' }]),
        json: async () => [{ id: 1, url: '/uploads/x.png' }],
      };
    }
    return {
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () =>
        JSON.stringify({ data: { documentId: 'doc_1', id: 1, slug: 'post', title: 'Post' } }),
      json: async () => ({ data: { documentId: 'doc_1', id: 1, slug: 'post', title: 'Post' } }),
    };
  });
}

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
      cmsCredentialsEnc: encryptSecret(
        JSON.stringify({ cmsType: 'STRAPI', apiToken: 't', collectionApiId: 'articles' }),
      ),
    },
  });
  siteId = site.id;

  const keyword = await db.keyword.create({ data: { siteId, term: 'a keyword', status: 'DONE' } });
  const article = await db.article.create({
    data: {
      siteId,
      keywordId: keyword.id,
      title: 'A Title',
      slug: 'a-title',
      contentMarkdown: '# Body',
      contentHtml: '<h1>Body</h1>',
      status: 'PENDING_REVIEW',
      currentVersion: 1,
    },
  });
  articleId = article.id;
});

describe('Spec §10.1.1 — no autonomous publishing', () => {
  it('refuses to publish for the system actor, and never reaches the CMS', async () => {
    // THE non-negotiable. Asserting the fetch call count, not merely that it
    // rejected, is what proves nothing left the process.
    const fetchFn = okFetch();
    await approveArticle(db, admin, articleId);

    await expect(
      // A cast is required precisely because the type system rejects this too.
      publishArticleToCms(db, systemActorFor(admin.organizationId) as never, articleId, {
        fetchFn,
      }),
    ).rejects.toBeInstanceOf(HumanActorRequiredError);

    expect(fetchFn).not.toHaveBeenCalled();
    await expect(db.article.findUniqueOrThrow({ where: { id: articleId } })).resolves.toMatchObject(
      { status: 'APPROVED' },
    );
  });

  it('audits a blocked publish with a null actorId so the FK cannot eat the signal', async () => {
    const fetchFn = okFetch();
    await approveArticle(db, admin, articleId);
    await expect(
      publishArticleToCms(db, systemActorFor(admin.organizationId) as never, articleId, {
        fetchFn,
      }),
    ).rejects.toThrow();

    const audit = await db.auditLog.findFirstOrThrow({
      where: { action: 'article.publishBlocked' },
    });
    expect(audit.actorId).toBeNull();
    expect(audit.actorType).toBe('system');
    expect(audit.metadata).toMatchObject({ reason: 'reserved_actor_id', claimedActorId: 'system' });
    // The Audit page only lists rows filed under the reader's organisation.
    expect(audit.organizationId).toBe(admin.organizationId);
    expect(audit.brandId).not.toBeNull();
  });

  it('refuses an id that has no User row', async () => {
    await approveArticle(db, admin, articleId);
    const fetchFn = okFetch();
    await expect(
      publishArticleToCms(db, { id: 'clzzzzzzzzzzzzzzzzzzzzzzz' }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ reason: 'actor_not_found' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses a VIEWER and an EDITOR (publish is ADMIN-only)', async () => {
    await approveArticle(db, admin, articleId);
    const fetchFn = okFetch();
    await expect(
      publishArticleToCms(db, { id: viewer.id }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ reason: 'role_not_permitted' });
    await expect(
      publishArticleToCms(db, { id: editor.id }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ reason: 'role_not_permitted' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses a disabled admin even though the role still matches', async () => {
    await approveArticle(db, admin, articleId);
    await db.user.update({ where: { id: admin.id }, data: { status: 'DISABLED' } });
    const fetchFn = okFetch();
    await expect(
      publishArticleToCms(db, { id: admin.id, role: 'ADMIN' }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ reason: 'actor_disabled' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('refuses a stale session claiming a role the database no longer grants', async () => {
    // Auth.js uses JWT sessions and only re-reads the role at sign-in, so a
    // demoted user keeps asserting ADMIN until they log in again.
    await approveArticle(db, admin, articleId);
    await db.user.update({ where: { id: admin.id }, data: { role: 'VIEWER' } });
    const fetchFn = okFetch();

    await expect(
      publishArticleToCms(db, { id: admin.id, role: 'ADMIN' }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ reason: 'role_not_permitted' });
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it("refuses another organisation's admin even with an approval review on file", async () => {
    // A real, ACTIVE ADMIN, with a Review row that passes every review check:
    // the only thing wrong is the organisation, and that alone must stop it.
    const outsider = await createTestUser(db, {
      email: 'owner@other-agency.test',
      role: 'ADMIN',
      organizationId: 'org_b',
    });
    await db.article.update({ where: { id: articleId }, data: { status: 'APPROVED' } });
    const review = await db.review.create({
      data: { articleId, reviewerId: outsider.user.id, decision: 'APPROVED' },
    });
    const fetchFn = okFetch();

    for (const approval of [
      undefined,
      { origin: 'approval_event' as const, reviewId: review.id, version: 1 },
    ]) {
      await expect(
        publishArticleToCms(db, { id: outsider.user.id, role: 'ADMIN' }, articleId, {
          fetchFn,
          approval,
        }),
      ).rejects.toMatchObject({ name: 'HumanActorRequiredError', reason: 'org_mismatch' });
    }

    expect(fetchFn).not.toHaveBeenCalled();
    expect(await db.publishRecord.count({ where: { articleId } })).toBe(0);
    const blocked = await db.auditLog.findMany({
      where: { action: 'article.publishBlocked', entityId: articleId },
    });
    expect(blocked).toHaveLength(2);
    for (const row of blocked) {
      expect(row.actorId).toBeNull();
      expect(row.metadata).toMatchObject({
        reason: 'org_mismatch',
        claimedActorId: outsider.user.id,
      });
    }
    await expect(db.article.findUniqueOrThrow({ where: { id: articleId } })).resolves.toMatchObject(
      { status: 'APPROVED' },
    );
  });

  it('refuses to approve as the system actor', async () => {
    await expect(
      approveArticle(db, systemActorFor(admin.organizationId), articleId),
    ).rejects.toThrow(/authenticated human reviewer/);
  });
});

describe('approval-event proof (the reviewId anchor)', () => {
  it('requires a reviewId when the publish came from an event', async () => {
    await approveArticle(db, admin, articleId);
    await expect(
      assertHumanPublishActor(db, {
        claimed: { id: admin.id },
        articleId,
        origin: 'approval_event',
      }),
    ).rejects.toMatchObject({ reason: 'missing_review_proof' });
  });

  it('rejects a review belonging to a different article', async () => {
    const other = await db.keyword.create({ data: { siteId, term: 'other', status: 'DONE' } });
    const otherArticle = await db.article.create({
      data: { siteId, keywordId: other.id, status: 'PENDING_REVIEW' },
    });
    const { reviewId } = await approveArticleWithReview(otherArticle.id);

    await expect(
      assertHumanPublishActor(db, {
        claimed: { id: admin.id },
        articleId,
        origin: 'approval_event',
        reviewId,
      }),
    ).rejects.toMatchObject({ reason: 'review_article_mismatch' });
  });

  it('rejects a review that is not an approval', async () => {
    await rejectArticle(db, admin, articleId, 'no');
    const review = await db.review.findFirstOrThrow({ where: { articleId } });
    await expect(
      assertHumanPublishActor(db, {
        claimed: { id: admin.id },
        articleId,
        origin: 'approval_event',
        reviewId: review.id,
      }),
    ).rejects.toMatchObject({ reason: 'review_not_approval' });
  });

  it('rejects a review written by a different person', async () => {
    const { reviewId } = await approveArticleWithReview(articleId);
    await db.review.update({ where: { id: reviewId }, data: { reviewerId: editor.id } });
    await expect(
      assertHumanPublishActor(db, {
        claimed: { id: admin.id },
        articleId,
        origin: 'approval_event',
        reviewId,
      }),
    ).rejects.toMatchObject({ reason: 'review_actor_mismatch' });
  });

  it('rejects an approval that has gone stale', async () => {
    const { reviewId } = await approveArticleWithReview(articleId);
    await db.review.update({
      where: { id: reviewId },
      data: { createdAt: new Date(Date.now() - 25 * 60 * 60 * 1000) },
    });
    await expect(
      assertHumanPublishActor(db, {
        claimed: { id: admin.id },
        articleId,
        origin: 'approval_event',
        reviewId,
      }),
    ).rejects.toMatchObject({ reason: 'review_stale' });
  });

  it('grants publish for the approving admin, with the role read from the DB', async () => {
    const { reviewId } = await approveArticleWithReview(articleId);
    const grant = await assertHumanPublishActor(db, {
      claimed: { id: admin.id },
      articleId,
      origin: 'approval_event',
      reviewId,
    });
    expect(grant.actor).toEqual({
      id: admin.id,
      role: 'ADMIN',
      organizationId: admin.organizationId,
    });
    expect(grant.reviewId).toBe(reviewId);
  });
});

async function approveArticleWithReview(id: string): Promise<{ reviewId: string }> {
  await approveArticle(db, admin, id);
  const review = await db.review.findFirstOrThrow({
    where: { articleId: id, decision: 'APPROVED' },
  });
  return { reviewId: review.id };
}

describe('approveArticle emitter contract', () => {
  it('emits exactly one schema-valid payload and makes no CMS call itself', async () => {
    const payloads: ArticleApprovedData[] = [];
    const emit = async (payload: ArticleApprovedData) => {
      payloads.push(payload);
    };
    const result = await approveArticle(db, admin, articleId, { emit });

    expect(result.publish).toBe('queued');
    expect(payloads).toHaveLength(1);
    // Must satisfy the schema the worker will re-parse it against.
    const parsed = ArticleApprovedDataSchema.parse(payloads[0]);
    expect(parsed).toMatchObject({ articleId, siteId, actorId: admin.id, version: 1 });

    const review = await db.review.findFirstOrThrow({ where: { articleId } });
    expect(parsed.reviewId).toBe(review.id);
    // Approving does not itself touch the CMS.
    await expect(db.publishRecord.count()).resolves.toBe(0);
  });

  it('keeps the approval when the emitter throws', async () => {
    // Losing an approval because the event bus is down would be worse than not
    // auto-publishing, and the Publish button remains as the retry path.
    const emit = vi.fn(async () => {
      throw new Error('inngest unreachable');
    });
    const result = await approveArticle(db, admin, articleId, { emit });

    expect(result.publish).toBe('emit_failed');
    expect(result.article.status).toBe('APPROVED');
  });

  it('does not queue a publish when a precondition already fails', async () => {
    await db.site.update({ where: { id: siteId }, data: { status: 'PAUSED' } });
    const emit = vi.fn(async () => {});
    const result = await approveArticle(db, admin, articleId, { emit });

    expect(result.publish).toBe('blocked_preconditions');
    expect(result.publishNote).toMatch(/paused/i);
    expect(emit).not.toHaveBeenCalled();
  });

  it('refuses to approve an article that was already rejected', async () => {
    await rejectArticle(db, admin, articleId, 'no');
    // Previously this silently succeeded, because nothing validated from-state.
    await expect(approveArticle(db, admin, articleId)).rejects.toBeInstanceOf(
      IllegalArticleTransitionError,
    );
  });
});

describe('only the version a human signed can be published', () => {
  const PNG =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
  const picture = { mimeType: 'image/png', dataBase64: PNG };
  const edits = { title: 'A Title', contentMarkdown: '# Never approved' };
  const strapiDown = () => vi.fn(async () => new Response('down', { status: 503 }));
  const read = () => db.article.findUniqueOrThrow({ where: { id: articleId } });

  /** The event the worker gets, for whatever version was approved. */
  async function approval(): Promise<{
    origin: 'approval_event';
    reviewId: string;
    version: number;
  }> {
    const { article } = await approveArticle(db, admin, articleId);
    const review = await db.review.findFirstOrThrow({
      where: { articleId, decision: 'APPROVED' },
      orderBy: { createdAt: 'desc' },
    });
    return { origin: 'approval_event', reviewId: review.id, version: article.currentVersion };
  }

  it('sends an edit made after a failed publish back to review, and never retries it', async () => {
    const signed = await approval();
    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, {
        approval: signed,
        fetchFn: strapiDown(),
      }),
    ).rejects.toMatchObject({ name: 'ArticlePublishError', permanent: false });

    const edited = await updateArticleDraft(db, editor, articleId, edits);
    expect(edited).toMatchObject({ status: 'PENDING_REVIEW', currentVersion: 2 });

    const retry = okFetch();
    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { approval: signed, fetchFn: retry }),
    ).rejects.toMatchObject({ name: 'ArticlePublishError', permanent: true });
    expect(retry).not.toHaveBeenCalled();
  });

  it('refuses a version nobody signed, from the event and from Try again', async () => {
    const signed = await approval();
    // However the content got past the approval, the signature does not cover it.
    await db.article.update({
      where: { id: articleId },
      data: { status: 'PUBLISH_FAILED', currentVersion: 2, contentMarkdown: '# Never approved' },
    });

    const fetchFn = okFetch();
    for (const approvalProof of [signed, { ...signed, version: 2 }, undefined]) {
      await expect(
        publishArticleToCms(db, { id: admin.id }, articleId, { approval: approvalProof, fetchFn }),
      ).rejects.toMatchObject({
        name: 'ArticlePublishError',
        message: expect.stringMatching(/changed after it was approved/),
        permanent: true,
      });
    }
    expect(fetchFn).not.toHaveBeenCalled();
    expect(await db.publishRecord.count({ where: { articleId } })).toBe(0);
    const blocked = await db.auditLog.findMany({ where: { action: 'article.publishBlocked' } });
    expect(blocked).toHaveLength(3);
    expect(blocked[0]?.metadata).toMatchObject({ reason: 'version_not_approved', version: 2 });
  });

  it('refuses an old event once a newer version has been approved', async () => {
    const first = await approval();
    await updateArticleDraft(db, editor, articleId, edits);
    const second = await approval();

    const fetchFn = okFetch();
    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { approval: first, fetchFn }),
    ).rejects.toMatchObject({ permanent: true });
    expect(fetchFn).not.toHaveBeenCalled();

    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { approval: second, fetchFn }),
    ).resolves.toMatchObject({ status: 'PUBLISHED' });
  });

  describe('images', () => {
    const generated = () =>
      vi.fn(async () => Response.json({ data: [{ b64_json: PNG }], usage: { cost: 0.03 } }));
    let imageId: string;

    beforeEach(async () => {
      await db.article.update({ where: { id: articleId }, data: { imagePrompt: 'A desk' } });
      const image = await db.articleImage.create({
        data: { articleId, position: 0, prompt: 'A chart', alt: 'Chart' },
      });
      imageId = image.id;
    });

    const changes: Array<[string, () => Promise<unknown>]> = [
      ['uploading the hero', () => uploadArticleImage(db, editor, articleId, picture)],
      [
        'generating the hero',
        () => generateArticleImage(db, editor, articleId, { apiKey: 'k', fetchFn: generated() }),
      ],
      ['uploading an in-body image', () => uploadArticleInlineImage(db, editor, imageId, picture)],
      [
        'generating an in-body image',
        () =>
          generateArticleInlineImage(db, editor, imageId, { apiKey: 'k', fetchFn: generated() }),
      ],
    ];

    it.each(changes)('%s reopens a signed article and is audited', async (_name, change) => {
      for (const status of ['APPROVED', 'PUBLISHED', 'PUBLISH_FAILED'] as const) {
        const before = await db.article.update({ where: { id: articleId }, data: { status } });
        await change();
        await expect(read()).resolves.toMatchObject({
          status: 'PENDING_REVIEW',
          currentVersion: before.currentVersion + 1,
        });
      }
      const reopened = await db.auditLog.findMany({
        where: { action: 'article.reopenedForReview', entityId: articleId },
      });
      expect(reopened).toHaveLength(3);
      expect(reopened[0]).toMatchObject({ actorId: editor.id });
      // A picture is not a text revision, so the revision list stays readable.
      expect(await db.articleRevision.count({ where: { articleId } })).toBe(0);
    });

    it.each(changes)('%s stops a reviewer who has the old one on screen', async (_name, change) => {
      const onScreen = await read();
      await change();
      await expect(
        approveArticle(db, admin, articleId, { expectedVersion: onScreen.currentVersion }),
      ).rejects.toMatchObject({ name: 'ArticleApprovalBlockedError' });
      await expect(read()).resolves.toMatchObject({ status: 'PENDING_REVIEW' });
    });

    it.each(changes)('%s waits while the article is being sent', async (_name, change) => {
      const before = await db.article.update({
        where: { id: articleId },
        data: { status: 'PUBLISHING' },
      });
      await expect(change()).rejects.toBeInstanceOf(UserFacingError);
      await expect(read()).resolves.toMatchObject({
        status: 'PUBLISHING',
        currentVersion: before.currentVersion,
        imageDataBase64: null,
      });
      // Refused before the AI provider was asked, so nothing was spent.
      expect(await db.usageRecord.count()).toBe(0);
    });

    it('keeps the bill when publishing starts while an image is being made', async () => {
      const fetchFn = vi.fn(async () => {
        await db.article.update({ where: { id: articleId }, data: { status: 'PUBLISHING' } });
        return generated()();
      });
      await expect(
        generateArticleImage(db, editor, articleId, { apiKey: 'k', fetchFn }),
      ).rejects.toBeInstanceOf(UserFacingError);
      expect(await db.usageRecord.count({ where: { purpose: 'hero_image' } })).toBe(1);
    });

    it('puts a new image on a published article once it is approved again', async () => {
      await publishArticleToCms(db, { id: admin.id }, articleId, {
        approval: await approval(),
        fetchFn: okFetch(),
      });
      await uploadArticleImage(db, editor, articleId, picture);

      const fetchFn = okFetch();
      await publishArticleToCms(db, { id: admin.id }, articleId, {
        approval: await approval(),
        fetchFn,
      });
      const methods = fetchFn.mock.calls.map(([, init]) => init?.method);
      expect(methods).toContain('PUT');
    });
  });

  it('refuses text edits while the article is being sent', async () => {
    await db.article.update({ where: { id: articleId }, data: { status: 'PUBLISHING' } });
    await expect(updateArticleDraft(db, editor, articleId, edits)).rejects.toBeInstanceOf(
      UserFacingError,
    );
    await expect(read()).resolves.toMatchObject({ contentMarkdown: '# Body', currentVersion: 1 });
  });
});

describe('publish idempotency', () => {
  it('uses a deterministic key scoped to the article version', async () => {
    await approveArticle(db, admin, articleId);
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: okFetch() });

    const record = await db.publishRecord.findFirstOrThrow({ where: { articleId } });
    expect(record.idempotencyKey).toBe(`publish:${articleId}:1`);
    expect(record.status).toBe('success');
  });

  it('does not call the CMS twice for the same version', async () => {
    await approveArticle(db, admin, articleId);
    const first = okFetch();
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: first });

    const second = okFetch();
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: second });

    expect(second).not.toHaveBeenCalled();
    await expect(db.publishRecord.count({ where: { articleId } })).resolves.toBe(1);
  });

  it('lets a failed publish be retried at the same version', async () => {
    // Keying on version would otherwise break the retry path with a unique
    // constraint violation on the existing row.
    await approveArticle(db, admin, articleId);
    const failing = vi.fn(async () => ({
      ok: false,
      status: 500,
      statusText: 'Server Error',
      text: async () => 'boom',
      json: async () => ({}),
    }));
    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: failing }),
    ).rejects.toBeInstanceOf(ArticlePublishError);

    await expect(db.article.findUniqueOrThrow({ where: { id: articleId } })).resolves.toMatchObject(
      { status: 'PUBLISH_FAILED' },
    );

    const retry = okFetch();
    const published = await publishArticleToCms(db, { id: admin.id }, articleId, {
      fetchFn: retry,
    });
    expect(published.status).toBe('PUBLISHED');
    await expect(db.publishRecord.count({ where: { articleId } })).resolves.toBe(1);
  });

  it('records a category lookup that fails as a failed publish, with the reason', async () => {
    await db.article.update({ where: { id: articleId }, data: { categorySlug: 'guides' } });
    await approveArticle(db, admin, articleId);
    const fetchFn = vi.fn(async () =>
      Response.json({ error: { message: 'Forbidden' } }, { status: 403 }),
    );

    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ name: 'ArticlePublishError', permanent: true });

    await expect(db.article.findUniqueOrThrow({ where: { id: articleId } })).resolves.toMatchObject(
      { status: 'PUBLISH_FAILED' },
    );
    const record = await db.publishRecord.findFirstOrThrow({ where: { articleId } });
    expect(record).toMatchObject({
      status: 'failed',
      error: expect.stringMatching(/categories.*403/),
    });
  });

  it('finds the post an earlier attempt created when the answer got lost', async () => {
    await approveArticle(db, admin, articleId);
    let created: string | null = null;
    const methods: string[] = [];
    const fetchFn = vi.fn(async (_url: string, init?: { method?: string }) => {
      if (init?.method === undefined) {
        return Response.json({
          data: created
            ? [{ documentId: 'doc_lost', title: 'A Title', slug: 'a-title', createdAt: created }]
            : [],
        });
      }
      methods.push(init.method);
      if (init.method === 'POST') {
        created = new Date().toISOString();
        throw new TypeError('fetch failed');
      }
      return Response.json({ data: { documentId: 'doc_lost', slug: 'a-title' } });
    });

    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ permanent: false });
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn });

    expect(methods).toEqual(['POST', 'PUT']);
    await expect(
      db.publishRecord.findFirstOrThrow({ where: { articleId } }),
    ).resolves.toMatchObject({ status: 'success', cmsPostId: 'doc_lost' });
  });

  it('leaves a paused site at APPROVED rather than PUBLISH_FAILED', async () => {
    await approveArticle(db, admin, articleId);
    await db.site.update({ where: { id: siteId }, data: { status: 'PAUSED' } });
    const fetchFn = okFetch();

    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn }),
    ).rejects.toBeInstanceOf(ArticlePublishError);

    // Nothing was attempted, so nothing failed.
    expect(fetchFn).not.toHaveBeenCalled();
    await expect(db.article.findUniqueOrThrow({ where: { id: articleId } })).resolves.toMatchObject(
      { status: 'APPROVED' },
    );
  });

  it('audits the publish with the verified human actor', async () => {
    await approveArticle(db, admin, articleId);
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: okFetch() });

    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'article.published' } });
    expect(audit.actorId).toBe(admin.id);
    expect(audit.actorType).toBe('human');
  });
});

describe('WordPress sites', () => {
  /** A WordPress that accepts everything and remembers what was saved. */
  function wordPress() {
    const saves: Array<{ path: string; body: Record<string, unknown> }> = [];
    const fetchFn = vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
      const path = new URL(url).pathname.replace('/wp-json/wp/v2', '');
      if (init?.method !== 'POST') {
        if (path === '/posts/42') {
          return Response.json({
            id: 42,
            status: 'publish',
            slug: 'a-title',
            title: { raw: 'A Title' },
            date_gmt: null,
          });
        }
        if (path === '/categories')
          return Response.json([{ id: 3, slug: 'guides', name: 'Guides' }]);
        return Response.json([]);
      }
      const body = JSON.parse(String(init.body)) as Record<string, unknown>;
      saves.push({ path, body });
      return Response.json({
        id: 42,
        status: body.status,
        link: 'https://blog.example.com/2026/12/a-title/',
      });
    });
    return { fetchFn, saves };
  }

  const connect = (publicationStatus: 'DRAFT' | 'PUBLISHED') =>
    setSiteCredentials(db, admin, siteId, {
      cmsType: 'WORDPRESS',
      username: 'scribe',
      applicationPassword: 'abcd efgh',
      publicationStatus,
    });

  const rename = (title: string, slug = 'a-title') =>
    updateArticleDraft(db, admin, articleId, {
      title,
      slug,
      metaDescription: 'Short.',
      contentMarkdown: 'Body.',
    });

  it('need the same human approval, and nothing is sent without it', async () => {
    await connect('PUBLISHED');
    const wp = wordPress();
    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: wp.fetchFn }),
    ).rejects.toThrow(/Approve the article/);
    await approveArticle(db, admin, articleId);
    await expect(
      publishArticleToCms(db, systemActorFor(admin.organizationId) as never, articleId, {
        fetchFn: wp.fetchFn,
      }),
    ).rejects.toBeInstanceOf(HumanActorRequiredError);
    expect(wp.fetchFn).not.toHaveBeenCalled();
  });

  it('get the approved article once, and later versions in the same post', async () => {
    await connect('PUBLISHED');
    await db.article.update({ where: { id: articleId }, data: { categorySlug: 'guides' } });
    const wp = wordPress();
    const send = () =>
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: wp.fetchFn });

    await approveArticle(db, admin, articleId);
    await send();
    await send();
    expect(wp.saves).toEqual([
      {
        path: '/posts',
        body: expect.objectContaining({ title: 'A Title', status: 'publish', categories: [3] }),
      },
    ]);
    await expect(
      db.publishRecord.findFirstOrThrow({ where: { articleId } }),
    ).resolves.toMatchObject({
      status: 'success',
      url: 'https://blog.example.com/2026/12/a-title/',
    });

    await rename('A Better Title', 'a-better-title');
    await approveArticle(db, admin, articleId);
    await send();
    expect(wp.saves.at(-1)).toMatchObject({
      path: '/posts/42',
      body: { title: 'A Better Title', slug: 'a-better-title' },
    });
  });

  it('record why WordPress refused, and do not retry by themselves', async () => {
    await connect('PUBLISHED');
    await approveArticle(db, admin, articleId);
    const fetchFn = vi.fn(async () =>
      Response.json({ code: 'incorrect_password', message: 'Wrong password.' }, { status: 401 }),
    );
    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn }),
    ).rejects.toMatchObject({ name: 'ArticlePublishError', permanent: true });
    await expect(getArticlePublishStatus(db, admin, articleId)).resolves.toMatchObject({
      phase: 'failed',
      reason: expect.stringMatching(/application password/),
    });
  });

  it('say whether approving goes live or saves a draft', async () => {
    for (const [status, mode] of [
      ['DRAFT', 'draft'],
      ['PUBLISHED', 'live'],
    ] as const) {
      await connect(status);
      await expect(getArticlePublishStatus(db, admin, articleId)).resolves.toMatchObject({
        target: { mode, blocker: null },
      });
    }
  });

  it('do not mix up post numbers with a CMS the site used before', async () => {
    await approveArticle(db, admin, articleId);
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: okFetch() });
    await connect('PUBLISHED');
    await rename('Moved to WordPress');
    await approveArticle(db, admin, articleId);
    const wp = wordPress();
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: wp.fetchFn });
    expect(wp.saves.map((save) => save.path)).toEqual(['/posts']);

    await setSiteCredentials(db, admin, siteId, { cmsType: 'STRAPI', apiToken: 't' });
    await rename('Back to Strapi');
    await approveArticle(db, admin, articleId);
    const strapi = okFetch();
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: strapi });
    const updates = strapi.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(updates.map(([url]) => url)).toEqual([expect.stringMatching(/\/doc_1(\?|$)/)]);
  });

  it('offer their own categories and tags', async () => {
    await connect('DRAFT');
    await expect(
      listSiteTaxonomy(db, admin, siteId, { fetchFn: wordPress().fetchFn }),
    ).resolves.toEqual({ categories: [{ name: 'Guides', slug: 'guides' }], tags: [] });
  });

  it('need an address for the article, or a lost answer could post it twice', async () => {
    await connect('PUBLISHED');
    await db.article.update({ where: { id: articleId }, data: { slug: '' } });
    await approveArticle(db, admin, articleId);
    await expect(getArticlePublishStatus(db, admin, articleId)).resolves.toMatchObject({
      phase: 'not_sent',
      reason: expect.stringMatching(/slug/),
    });
    const wp = wordPress();
    await expect(
      publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: wp.fetchFn }),
    ).rejects.toMatchObject({ message: expect.stringMatching(/slug/), permanent: true });
    expect(wp.fetchFn).not.toHaveBeenCalled();
  });

  it('never offer an article a link to itself or to a website the client left', async () => {
    await connect('DRAFT');
    await db.styleGuide.create({ data: { siteId, systemPrompt: 'Write plainly.' } });
    // Published by hand from our draft, then found in the sitemap.
    await db.sitePost.create({
      data: {
        siteId,
        url: 'https://blog.example.com/2026/12/a-title',
        slug: 'a-title',
        title: 'A Title',
        source: 'sitemap',
      },
    });
    const own = await getArticleWritingBrief(db, admin, { articleId });
    expect(own.internalLinks).toEqual([]);

    await db.sitePost.deleteMany();
    await connect('PUBLISHED');
    await approveArticle(db, admin, articleId);
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: wordPress().fetchFn });
    await db.site.update({ where: { id: siteId }, data: { baseUrl: 'https://new.example.com' } });
    const other = await getArticleWritingBrief(db, admin, { siteId, keyword: 'another keyword' });
    expect(other.internalLinks).toEqual([]);
  });

  it('are linked to by the address WordPress gave the post', async () => {
    await connect('PUBLISHED');
    await approveArticle(db, admin, articleId);
    await publishArticleToCms(db, { id: admin.id }, articleId, { fetchFn: wordPress().fetchFn });
    await db.styleGuide.create({ data: { siteId, systemPrompt: 'Write plainly.' } });
    const brief = await getArticleWritingBrief(db, admin, { siteId, keyword: 'another keyword' });
    expect(JSON.stringify(brief)).toContain('https://blog.example.com/2026/12/a-title/');
  });
});
