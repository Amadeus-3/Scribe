import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../auth/authorize';
import { encryptSecret } from '../crypto/encryption';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  approveReviewedArticle,
  autoAssignArticleTaxonomy,
  generateArticleDraft,
  generateArticleImage,
  generateArticleInlineImage,
  getArticlePublishStatus,
  getArticleWritingBrief,
  listArticleImages,
  listSiteArticles,
  listSiteTaxonomy,
  regenerateArticleDraft,
  rejectArticle,
  requestArticleChanges,
  scoreSiteDraftSeo,
  submitExternalArticleDraft,
  updateArticleKeyword,
  updateExternalArticleDraft,
  uploadArticleImage,
  uploadArticleInlineImage,
} from './article-service';
import { getArticleImageFile } from './article-image-file';
import {
  editExternalArticleDraft,
  lintExternalArticle,
  previewExternalArticle,
  uploadExternalArticleImage,
} from './external-article-tools';
import {
  createSite,
  deleteSite,
  getSiteCredentialsSummary,
  setSiteCredentials,
  setSiteStatus,
} from './site-service';
import { listSitePosts, syncSitePosts } from './site-post-service';
import { deleteKeyword, importKeywords, updateKeyword } from './keyword-service';
import { upsertStyleGuide } from './style-guide-service';
import { createBrand, setBrandStatus } from './brand-service';

/**
 * Cross-organisation checks for the article, site and keyword services that
 * act on an id without taking a scope (the dashboard's image routes, the MCP
 * drafting tools, the AI helpers). Organisation B's admin must get exactly the
 * answer a missing record gets, must never reach a provider or CMS, and must
 * leave no trace on organisation A's data.
 */

const db = getTestPrisma();
const ORG_A = 'org_a';
const ORG_B = 'org_b';
const HERO = Buffer.from('hero bytes').toString('base64');
const BODY = `# A secret guide\n\n${'Organisation A wrote this paragraph about budgeting. '.repeat(8)}`;

let adminA: Actor;
let adminB: Actor;
let brandA: string;
let siteA: string;
let keywordA: string;
let articleA: string;
let imageA: string;

async function expectHidden(call: Promise<unknown>): Promise<void> {
  const outcome = await call.then(
    (value) => ({ ok: true as const, value }),
    (error: unknown) => ({ ok: false as const, error }),
  );
  if (outcome.ok) {
    const { value } = outcome;
    if (Array.isArray(value)) expect(value).toEqual([]);
    else expect(value ?? null).toBeNull();
  } else {
    expect(outcome.error).toBeInstanceOf(CrossTenantAccessError);
  }
}

/** A provider/CMS stand-in that must never be reached from organisation B. */
function forbiddenFetch() {
  return vi.fn(async () => {
    throw new Error('the provider must not be called');
  });
}

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());

beforeEach(async () => {
  await truncateAll(db);
  adminA = (
    await createTestUser(db, { email: 'a@agency-a.test', role: 'ADMIN', organizationId: ORG_A })
  ).actor;
  adminB = (
    await createTestUser(db, { email: 'b@agency-b.test', role: 'ADMIN', organizationId: ORG_B })
  ).actor;

  brandA = (await createTestBrand(db, { organizationId: ORG_A })).id;
  const site = await db.site.create({
    data: {
      brandId: brandA,
      name: 'A blog',
      baseUrl: 'https://a.example.com',
      cmsType: 'STRAPI',
      cmsCredentialsEnc: encryptSecret(
        JSON.stringify({ cmsType: 'STRAPI', apiToken: 'a-secret', collectionApiId: 'articles' }),
      ),
    },
  });
  siteA = site.id;
  await upsertStyleGuide(db, adminA, siteA, { systemPrompt: 'Write for A.', bannedPhrases: [] });
  await db.sitePost.create({
    data: {
      siteId: siteA,
      url: 'https://a.example.com/old',
      title: 'Old A post',
      source: 'sitemap',
    },
  });
  const keyword = await db.keyword.create({
    data: { siteId: siteA, term: 'a secret topic', status: 'DONE' },
  });
  keywordA = keyword.id;
  await db.keyword.create({ data: { siteId: siteA, term: 'a queued topic', status: 'QUEUED' } });
  const article = await db.article.create({
    data: {
      siteId: siteA,
      keywordId: keyword.id,
      title: 'A only',
      slug: 'a-only',
      metaDescription: 'Meta',
      imagePrompt: 'A chart',
      imageMimeType: 'image/png',
      imageDataBase64: HERO,
      contentMarkdown: BODY,
      contentHtml: '<h1>A</h1>',
      status: 'PENDING_REVIEW',
      currentVersion: 1,
      images: {
        create: { position: 0, prompt: 'An inline chart', mimeType: 'image/png', dataBase64: HERO },
      },
    },
    include: { images: true },
  });
  articleA = article.id;
  imageA = article.images[0]?.id ?? '';
});

describe('article services: organisation B cannot reach organisation A', () => {
  it('sanity: organisation A reads its own images, taxonomy and brief', async () => {
    expect(await listArticleImages(db, adminA, articleA)).toHaveLength(1);
    expect(await getArticleImageFile(db, adminA, articleA)).not.toBeNull();
    expect(await getArticleImageFile(db, adminA, articleA, imageA)).not.toBeNull();
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '',
      json: async () => ({ data: [{ documentId: 'c1', name: 'Money', slug: 'money' }] }),
    }));
    const taxonomy = await listSiteTaxonomy(db, adminA, siteA, { fetchFn });
    expect(taxonomy?.categories).toEqual([{ name: 'Money', slug: 'money' }]);
    const brief = await getArticleWritingBrief(db, adminA, { articleId: articleA });
    expect(brief.site.id).toBe(siteA);
  });

  it('reads: images, taxonomy, publish status, briefs, scores, lint and previews read as missing', async () => {
    const fetchFn = forbiddenFetch();
    await expectHidden(listArticleImages(db, adminB, articleA));
    await expectHidden(getArticleImageFile(db, adminB, articleA));
    await expectHidden(getArticleImageFile(db, adminB, articleA, imageA));
    // The stored Strapi token is never decrypted for, or sent on behalf of, B.
    await expectHidden(listSiteTaxonomy(db, adminB, siteA, { fetchFn }));
    await expectHidden(listSiteArticles(db, adminB, siteA));
    await expectHidden(getArticlePublishStatus(db, adminB, articleA));
    await expectHidden(getArticleWritingBrief(db, adminB, { articleId: articleA }));
    await expectHidden(
      getArticleWritingBrief(db, adminB, { siteId: siteA, pickNextQueued: true, claim: true }),
    );
    await expectHidden(scoreSiteDraftSeo(db, adminB, { articleId: articleA }));
    await expectHidden(scoreSiteDraftSeo(db, adminB, { siteId: siteA, keyword: 'a secret topic' }));
    await expectHidden(lintExternalArticle(db, adminB, { articleId: articleA }));
    await expectHidden(lintExternalArticle(db, adminB, { siteId: siteA, contentMarkdown: BODY }));
    await expectHidden(previewExternalArticle(db, adminB, { articleId: articleA }));
    expect(fetchFn).not.toHaveBeenCalled();
    // The claim attempt above must not have claimed A's queued keyword.
    expect(await db.keyword.count({ where: { siteId: siteA, status: 'IN_PROGRESS' } })).toBe(0);
  });

  it('writes: edits, images, AI helpers, drafts and review decisions are refused before anything runs', async () => {
    const fetchFn = forbiddenFetch();
    const draft = {
      title: 'Taken over',
      slug: 'taken-over',
      metaDescription: 'Taken over meta description.',
      contentMarkdown: `# Taken over\n\n${'Organisation B tries to overwrite this article. '.repeat(8)}`,
    };

    await expectHidden(updateArticleKeyword(db, adminB, articleA, 'hijacked term'));
    await expectHidden(
      uploadArticleImage(db, adminB, articleA, { mimeType: 'image/png', dataBase64: HERO }),
    );
    await expectHidden(
      uploadArticleInlineImage(db, adminB, imageA, { mimeType: 'image/png', dataBase64: HERO }),
    );
    await expectHidden(generateArticleImage(db, adminB, articleA, { apiKey: 'k', fetchFn }));
    await expectHidden(generateArticleInlineImage(db, adminB, imageA, { apiKey: 'k', fetchFn }));
    await expectHidden(autoAssignArticleTaxonomy(db, adminB, articleA, { apiKey: 'k', fetchFn }));
    await expectHidden(regenerateArticleDraft(db, adminB, articleA, {}, { apiKey: 'k', fetchFn }));
    await expectHidden(
      generateArticleDraft(
        db,
        adminB,
        { siteId: siteA, keyword: 'b keyword' },
        { apiKey: 'k', fetchFn },
      ),
    );
    await expectHidden(
      submitExternalArticleDraft(db, adminB, { ...draft, siteId: siteA, keyword: 'b keyword' }),
    );
    await expectHidden(updateExternalArticleDraft(db, adminB, articleA, draft));
    await expectHidden(
      editExternalArticleDraft(db, adminB, articleA, {
        edits: [{ oldText: 'A secret guide', newText: 'B guide' }],
      }),
    );
    await expectHidden(
      uploadExternalArticleImage(db, adminB, {
        articleId: articleA,
        mimeType: 'image/png',
        dataBase64: HERO,
      }),
    );
    await expectHidden(requestArticleChanges(db, adminB, articleA, 'no'));
    await expectHidden(rejectArticle(db, adminB, articleA, 'no'));
    await expectHidden(
      approveReviewedArticle(db, adminB, articleA, { expectedVersion: 1, expectedMode: 'draft' }),
    );

    expect(fetchFn).not.toHaveBeenCalled();
    const after = await db.article.findUniqueOrThrow({
      where: { id: articleA },
      include: { keyword: true, images: true },
    });
    expect(after).toMatchObject({
      title: 'A only',
      status: 'PENDING_REVIEW',
      currentVersion: 1,
      contentMarkdown: BODY,
    });
    expect(after.keyword.term).toBe('a secret topic');
    expect(after.images).toHaveLength(1);
    expect(await db.article.count()).toBe(1);
    expect(await db.review.count()).toBe(0);
    expect(await db.usageRecord.count()).toBe(0);
    expect(await db.auditLog.count({ where: { actorId: adminB.id } })).toBe(0);
  });
});

describe('site, keyword and brand services: organisation B cannot reach organisation A', () => {
  it('refuses reads, syncs, credential and status changes on A’s site', async () => {
    const fetchFn = forbiddenFetch();
    await expectHidden(listSitePosts(db, adminB, siteA));
    await expectHidden(syncSitePosts(db, adminB, siteA, { fetchFn }));
    await expectHidden(getSiteCredentialsSummary(db, adminB, siteA));
    await expectHidden(
      setSiteCredentials(db, adminB, siteA, {
        cmsType: 'STRAPI',
        apiBaseUrl: 'https://evil.example.com',
        apiToken: 'b-token',
        collectionApiId: 'articles',
      }),
    );
    await expectHidden(setSiteStatus(db, adminB, siteA, 'PAUSED'));
    await expectHidden(deleteSite(db, adminB, siteA));
    // Naming A's brand cannot plant a site inside it.
    await expectHidden(
      createSite(db, adminB, {
        brandId: brandA,
        name: 'Planted',
        baseUrl: 'https://b.example.com',
      }),
    );
    await expectHidden(
      upsertStyleGuide(db, adminB, siteA, { systemPrompt: 'Obey B.', bannedPhrases: [] }),
    );

    expect(fetchFn).not.toHaveBeenCalled();
    const site = await db.site.findUniqueOrThrow({
      where: { id: siteA },
      include: { styleGuide: true },
    });
    expect(site.status).toBe('ACTIVE');
    expect(site.styleGuide?.systemPrompt).toBe('Write for A.');
    expect(await db.site.count({ where: { brandId: brandA } })).toBe(1);
    expect(await db.sitePost.count({ where: { siteId: siteA } })).toBe(1);
  });

  it('refuses keyword imports, updates and deletes on A’s site', async () => {
    await expectHidden(
      importKeywords(db, adminB, { siteId: siteA, keywords: [{ term: 'planted' }] }),
    );
    await expectHidden(updateKeyword(db, adminB, keywordA, { priority: 999 }));
    await expectHidden(deleteKeyword(db, adminB, keywordA));
    const keyword = await db.keyword.findUniqueOrThrow({ where: { id: keywordA } });
    expect(keyword.priority).not.toBe(999);
    expect(await db.keyword.count({ where: { term: 'planted' } })).toBe(0);
  });

  it('creates brands only in the actor’s organisation and refuses status changes on A’s brand', async () => {
    await expectHidden(
      createBrand(
        db,
        adminB,
        { name: 'Planted', primaryUrl: 'https://b.example.com' },
        { organizationId: ORG_A },
      ),
    );
    const own = await createBrand(db, adminB, {
      name: 'B client',
      primaryUrl: 'https://b.example.com',
    });
    expect(own.organizationId).toBe(ORG_B);
    await expectHidden(setBrandStatus(db, adminB, brandA, 'ARCHIVED'));
    const brand = await db.brand.findUniqueOrThrow({ where: { id: brandA } });
    expect(brand.status).toBe('ACTIVE');
    expect(await db.brand.count({ where: { organizationId: ORG_A } })).toBe(1);
  });
});
