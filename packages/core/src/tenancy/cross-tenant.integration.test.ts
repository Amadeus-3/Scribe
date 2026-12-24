import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Actor } from '../auth/authorize';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { CrossTenantAccessError } from './scope';
import { getBrand, listBrands, updateBrand } from '../services/brand-service';
import { getSite, getSiteCredentials, listSites, updateSite } from '../services/site-service';
import { addKeywords, listKeywords } from '../services/keyword-service';
import { getStyleGuide } from '../services/style-guide-service';
import {
  approveArticle,
  findNextArticleToReview,
  getArticle,
  listArticlePublishRecords,
  listArticles,
  updateArticleDraft,
} from '../services/article-service';
import { getAsset, listAssets } from '../assets/asset-service';
import { listCampaigns } from '../campaign/campaign-service';
import { listClientShares } from '../client-share/client-share-service';
import { listCalendar } from '../calendar/calendar-service';
import { listTeam, setUserStatus, updateUserRole } from '../services/user-service';
import { getSettingsForActor } from '../services/settings-service';
import { assertWithinBudget } from '../cost/usage';

/**
 * Cross-tenant isolation: organisation B's admin must not be able to list,
 * read or change anything that belongs to organisation A. A record of another
 * organisation behaves exactly like a missing one (null, empty, or the 404
 * CrossTenantAccessError), so ids can't be probed.
 */

const db = getTestPrisma();

const ORG_A = 'org_a';
const ORG_B = 'org_b';

let adminA: Actor;
let adminB: Actor;
let userAId: string;
let brandA: string;
let siteA: string;
let articleA: string;
let assetA: string;
let campaignA: string;
let shareA: string;

/** The call must behave as if the record did not exist. */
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

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
  const a = await createTestUser(db, {
    email: 'owner@agency-a.test',
    role: 'ADMIN',
    organizationId: ORG_A,
  });
  const b = await createTestUser(db, {
    email: 'owner@agency-b.test',
    role: 'ADMIN',
    organizationId: ORG_B,
  });
  adminA = a.actor;
  adminB = b.actor;
  userAId = a.user.id;

  const brand = await createTestBrand(db, { organizationId: ORG_A, name: 'Agency A client' });
  brandA = brand.id;
  const site = await db.site.create({
    data: { brandId: brandA, name: 'A blog', baseUrl: 'https://a.example.com' },
  });
  siteA = site.id;
  const keyword = await db.keyword.create({
    data: { siteId: siteA, term: 'a secret topic', status: 'DONE' },
  });
  const article = await db.article.create({
    data: {
      siteId: siteA,
      keywordId: keyword.id,
      title: 'A only',
      slug: 'a-only',
      metaDescription: 'Meta',
      contentMarkdown: '# A\n\nBody.',
      contentHtml: '<h1>A</h1><p>Body.</p>',
      status: 'PENDING_REVIEW',
      currentVersion: 1,
    },
  });
  articleA = article.id;
  const asset = await db.mediaAsset.create({
    data: {
      brandId: brandA,
      kind: 'POST',
      status: 'PENDING_REVIEW',
      title: 'A post',
      templateId: 'post.quote.v1',
      aspectRatio: '4:5',
      formatProfiles: ['instagram_feed'],
      spec: { headline: 'A' },
      copy: { instagram_feed: { caption: 'A', hashtags: [] } },
      aiDisclosure: {},
    },
  });
  assetA = asset.id;
  const campaign = await db.campaign.create({
    data: { brandId: brandA, title: 'A campaign', plan: [{ kind: 'POST', count: 1 }] },
  });
  campaignA = campaign.id;
  const share = await db.clientShare.create({
    data: {
      brandId: brandA,
      title: 'For A client',
      tokenHash: `hash-${Math.random().toString(36).slice(2)}`,
      expiresAt: new Date(Date.now() + 86_400_000),
    },
  });
  shareA = share.id;
});

describe('cross-tenant isolation', () => {
  it('sanity: organisation A sees its own records', async () => {
    expect((await listBrands(db, adminA)).map((b) => b.id)).toContain(brandA);
    expect((await listSites(db, adminA)).map((s) => s.id)).toContain(siteA);
    expect((await listArticles(db, adminA)).map((a) => a.id)).toContain(articleA);
    expect((await listAssets(db, adminA)).map((a) => a.id)).toContain(assetA);
    expect((await listCampaigns(db, adminA)).map((c) => c.id)).toContain(campaignA);
    expect((await listClientShares(db, adminA)).map((s) => s.id)).toContain(shareA);
    expect((await listTeam(db, adminA)).map((m) => m.id)).toContain(userAId);
  });

  it('brands: B cannot list, read or edit A’s brand', async () => {
    expect((await listBrands(db, adminB)).map((b) => b.id)).not.toContain(brandA);
    await expectHidden(getBrand(db, adminB, brandA));
    await expectHidden(updateBrand(db, adminB, brandA, { name: 'Taken over' }));
    // A narrowing that names A's organisation is refused, not obeyed.
    await expectHidden(listBrands(db, adminB, { organizationId: ORG_A }));
  });

  it('sites: B cannot list, read, edit or decrypt A’s site', async () => {
    expect((await listSites(db, adminB)).map((s) => s.id)).not.toContain(siteA);
    await expectHidden(getSite(db, adminB, siteA));
    await expectHidden(updateSite(db, adminB, siteA, { name: 'Taken over' }));
    await expectHidden(getSiteCredentials(db, adminB, siteA));
    await expectHidden(getStyleGuide(db, adminB, siteA));
  });

  it('keywords: B cannot read or add to A’s site', async () => {
    await expectHidden(listKeywords(db, adminB, siteA));
    await expectHidden(addKeywords(db, adminB, { siteId: siteA, terms: ['injected keyword'] }));
    expect(await db.keyword.count({ where: { term: 'injected keyword' } })).toBe(0);
  });

  it('articles: B cannot list, read, edit, approve or follow A’s article', async () => {
    expect((await listArticles(db, adminB)).map((a) => a.id)).not.toContain(articleA);
    await expectHidden(getArticle(db, adminB, articleA));
    await expectHidden(
      updateArticleDraft(db, adminB, articleA, {
        title: 'Taken over',
        slug: 'taken',
        metaDescription: 'x',
        contentMarkdown: '# x',
      }),
    );
    await expectHidden(approveArticle(db, adminB, articleA));
    await expectHidden(listArticlePublishRecords(db, adminB, articleA));
    expect(await findNextArticleToReview(db, adminB, 'none')).not.toBe(articleA);
    const after = await db.article.findUniqueOrThrow({ where: { id: articleA } });
    expect(after.title).toBe('A only');
    expect(after.status).toBe('PENDING_REVIEW');
  });

  it('assets, campaigns, client links and calendar stay inside A', async () => {
    expect((await listAssets(db, adminB)).map((a) => a.id)).not.toContain(assetA);
    await expectHidden(getAsset(db, adminB, assetA));
    expect((await listCampaigns(db, adminB)).map((c) => c.id)).not.toContain(campaignA);
    expect((await listClientShares(db, adminB)).map((s) => s.id)).not.toContain(shareA);
    const calendar = await listCalendar(db, adminB, { from: '2026-01-01', to: '2027-12-31' });
    const ids = [...calendar.entries, ...calendar.unscheduled].map((e) => e.id);
    expect(ids).not.toContain(assetA);
  });

  it('team: B cannot see or manage A’s people', async () => {
    expect((await listTeam(db, adminB)).map((m) => m.id)).not.toContain(userAId);
    await expectHidden(updateUserRole(db, adminB, userAId, 'VIEWER'));
    await expectHidden(setUserStatus(db, adminB, userAId, 'DISABLED'));
    const after = await db.user.findUniqueOrThrow({ where: { id: userAId } });
    expect(after.role).toBe('ADMIN');
    expect(after.status).toBe('ACTIVE');
  });

  it('settings and budget are per organisation', async () => {
    // Without a platform-wide total, so only the per-organisation limits apply.
    vi.stubEnv('PLATFORM_MONTHLY_BUDGET_USD', '0');
    await db.setting.create({
      data: { organizationId: ORG_A, key: 'monthly_budget_usd', value: 7 },
    });
    expect((await getSettingsForActor(db, adminA)).monthly_budget_usd).toBe(7);
    expect((await getSettingsForActor(db, adminB)).monthly_budget_usd).toBe(50);

    // A has spent far past any limit; B's budget is untouched by it.
    await db.usageRecord.create({
      data: {
        organizationId: ORG_A,
        provider: 'openrouter',
        model: 'test-model',
        purpose: 'draft_section',
        costUsd: 500,
      },
    });
    await expect(assertWithinBudget(db, { organizationId: ORG_A })).rejects.toMatchObject({
      name: 'BudgetExceededError',
    });
    await expect(assertWithinBudget(db, { organizationId: ORG_B })).resolves.toBeUndefined();
    vi.unstubAllEnvs();
  });
});
