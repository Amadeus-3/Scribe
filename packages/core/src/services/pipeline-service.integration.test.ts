import { describe, it, expect, beforeAll, afterAll, afterEach, beforeEach, vi } from 'vitest';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import type { Actor } from '../auth/authorize';
import { systemActorFor } from '../auth/system-actor';
import { setSetting } from '../domain/settings';
import { rollingWindowStart } from '../pipeline/pacing';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  EventTenantMismatchError,
  claimKeyword,
  claimNextKeyword,
  listAutopilotOrganizations,
  listAutopilotSites,
  listAutopilotSitesBlockedOnStyleGuide,
  listOrganizationsAwaitingReview,
  listUnnotifiedForReview,
  loadSiteThroughput,
  markReviewNotified,
  planAutopilotTick,
  reclaimStaleKeywords,
  recordKeywordSkipped,
  releaseKeyword,
  requeueKeyword,
  resolveDigestRecipients,
  resolveEventTenant,
} from './pipeline-service';

const db = getTestPrisma();

const ORG_A = 'org_default';
const ORG_B = 'org_b';

let admin: Actor;
let siteId: string;
let brandId: string;

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
  ({ actor: admin } = await createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' }));
  const brand = await createTestBrand(db, { organizationId: ORG_A });
  brandId = brand.id;
  const site = await db.site.create({
    data: {
      brandId,
      name: 'Blog',
      baseUrl: 'https://blog.example.com',
      autopilotEnabled: true,
      styleGuide: { create: { systemPrompt: 'Write well.' } },
    },
  });
  siteId = site.id;
});

async function seedKeywords(count: number, over: Record<string, unknown> = {}): Promise<void> {
  await db.keyword.createMany({
    data: Array.from({ length: count }, (_, i) => ({
      siteId,
      term: `keyword ${i}`,
      status: 'QUEUED' as const,
      ...over,
    })),
  });
}

/** A second organisation with its own autopilot site, to prove nothing crosses over. */
async function seedOrgB(): Promise<{ brandId: string; siteId: string; actor: Actor }> {
  const { actor } = await createTestUser(db, {
    email: 'admin@b.test.local',
    role: 'ADMIN',
    organizationId: ORG_B,
  });
  const brand = await createTestBrand(db, { organizationId: ORG_B });
  const site = await db.site.create({
    data: {
      brandId: brand.id,
      name: 'B blog',
      baseUrl: 'https://b.example.com',
      autopilotEnabled: true,
      styleGuide: { create: { systemPrompt: 'Write well.' } },
    },
  });
  return { brandId: brand.id, siteId: site.id, actor };
}

describe('claimNextKeyword (atomicity IS the behaviour)', () => {
  it('hands a distinct keyword to every concurrent caller, never the same one twice', async () => {
    // The core race: two ticks (or a tick and a retry) running at once must not
    // both draft the same keyword. FOR UPDATE SKIP LOCKED is what guarantees it,
    // and only a real database can demonstrate that.
    await seedKeywords(5);

    const claims = await Promise.all(
      Array.from({ length: 5 }, () => claimNextKeyword(db, siteId, ORG_A)),
    );

    const ids = claims.map((c) => c?.id).filter((id): id is string => Boolean(id));
    expect(ids).toHaveLength(5);
    expect(new Set(ids).size).toBe(5);
    await expect(db.keyword.count({ where: { status: 'IN_PROGRESS' } })).resolves.toBe(5);
  });

  it('returns null when the queue is empty', async () => {
    await seedKeywords(1);
    await claimNextKeyword(db, siteId, ORG_A);
    await expect(claimNextKeyword(db, siteId, ORG_A)).resolves.toBeNull();
  });

  it('sets claimedAt so a crashed claim can later be detected as stale', async () => {
    await seedKeywords(1);
    const claimed = await claimNextKeyword(db, siteId, ORG_A);
    const row = await db.keyword.findUniqueOrThrow({ where: { id: claimed?.id } });
    expect(row.status).toBe('IN_PROGRESS');
    expect(row.claimedAt).toBeInstanceOf(Date);
  });

  it('never returns a keyword that already produced an article', async () => {
    await seedKeywords(1);
    const keyword = await db.keyword.findFirstOrThrow();
    await db.article.create({
      data: { siteId, keywordId: keyword.id, status: 'PENDING_REVIEW' },
    });
    // Force it back to QUEUED to prove the NOT EXISTS guard, not the status.
    await db.keyword.update({ where: { id: keyword.id }, data: { status: 'QUEUED' } });
    await expect(claimNextKeyword(db, siteId, ORG_A)).resolves.toBeNull();
  });

  it('claims the highest priority first, then the best discovery score', async () => {
    await db.keyword.createMany({
      data: [
        { siteId, term: 'low', priority: 0, discoveryScore: 0.9 },
        { siteId, term: 'high', priority: 10, discoveryScore: 0.1 },
        { siteId, term: 'mid', priority: 0, discoveryScore: 0.95 },
      ],
    });
    await expect(claimNextKeyword(db, siteId, ORG_A)).resolves.toMatchObject({ term: 'high' });
    await expect(claimNextKeyword(db, siteId, ORG_A)).resolves.toMatchObject({ term: 'mid' });
  });

  it('does not cross site boundaries', async () => {
    const other = await db.site.create({
      data: { brandId, name: 'Other', baseUrl: 'https://other.example.com' },
    });
    await db.keyword.create({ data: { siteId: other.id, term: 'theirs' } });
    await expect(claimNextKeyword(db, siteId, ORG_A)).resolves.toBeNull();
  });

  it('claims nothing when the site belongs to another organisation', async () => {
    await seedKeywords(1);
    await seedOrgB();
    await expect(claimNextKeyword(db, siteId, ORG_B)).resolves.toBeNull();
    await expect(db.keyword.count({ where: { status: 'QUEUED' } })).resolves.toBe(1);
  });
});

describe('claimKeyword', () => {
  it('claims a keyword of the organisation and nothing for another one', async () => {
    await seedKeywords(1);
    await seedOrgB();
    const keyword = await db.keyword.findFirstOrThrow();
    await expect(claimKeyword(db, keyword.id, ORG_B)).resolves.toBeNull();
    await expect(claimKeyword(db, keyword.id, ORG_A)).resolves.toMatchObject({ id: keyword.id });
  });
});

describe('releaseKeyword', () => {
  it('releases an in-progress claim and clears claimedAt', async () => {
    await seedKeywords(1);
    const claimed = await claimNextKeyword(db, siteId, ORG_A);
    if (!claimed) throw new Error('expected a claim');
    await expect(releaseKeyword(db, claimed.id, 'SKIPPED', ORG_A)).resolves.toBe(true);
    const row = await db.keyword.findUniqueOrThrow({ where: { id: claimed.id } });
    expect(row.status).toBe('SKIPPED');
    expect(row.claimedAt).toBeNull();
  });

  it('refuses to clobber a keyword that already completed', async () => {
    // Without the IN_PROGRESS compare-and-set, a late failure handler would
    // flip a DONE keyword back to QUEUED and the article would be drafted twice.
    await seedKeywords(1);
    const claimed = await claimNextKeyword(db, siteId, ORG_A);
    if (!claimed) throw new Error('expected a claim');
    await db.keyword.update({ where: { id: claimed.id }, data: { status: 'DONE' } });

    await expect(releaseKeyword(db, claimed.id, 'QUEUED', ORG_A)).resolves.toBe(false);
    await expect(
      db.keyword.findUniqueOrThrow({ where: { id: claimed.id } }),
    ).resolves.toMatchObject({ status: 'DONE' });
  });

  it("does not release another organisation's claim", async () => {
    await seedKeywords(1);
    const claimed = await claimNextKeyword(db, siteId, ORG_A);
    if (!claimed) throw new Error('expected a claim');
    await expect(releaseKeyword(db, claimed.id, 'SKIPPED', ORG_B)).resolves.toBe(false);
    await expect(
      db.keyword.findUniqueOrThrow({ where: { id: claimed.id } }),
    ).resolves.toMatchObject({ status: 'IN_PROGRESS' });
  });
});

describe('reclaimStaleKeywords', () => {
  it('returns claims older than the threshold and leaves fresh ones alone', async () => {
    await seedKeywords(2);
    const stale = await claimNextKeyword(db, siteId, ORG_A);
    const fresh = await claimNextKeyword(db, siteId, ORG_A);
    if (!stale || !fresh) throw new Error('expected two claims');
    await db.keyword.update({
      where: { id: stale.id },
      data: { claimedAt: new Date(Date.now() - 120 * 60_000) },
    });

    await expect(reclaimStaleKeywords(db, 60)).resolves.toBe(1);
    await expect(db.keyword.findUniqueOrThrow({ where: { id: stale.id } })).resolves.toMatchObject({
      status: 'QUEUED',
      claimedAt: null,
    });
    await expect(db.keyword.findUniqueOrThrow({ where: { id: fresh.id } })).resolves.toMatchObject({
      status: 'IN_PROGRESS',
    });
  });

  it("with a scope, only returns that organisation's stale claims", async () => {
    const b = await seedOrgB();
    const old = new Date(Date.now() - 120 * 60_000);
    const mine = await db.keyword.create({
      data: { siteId, term: 'mine', status: 'IN_PROGRESS', claimedAt: old },
    });
    const theirs = await db.keyword.create({
      data: { siteId: b.siteId, term: 'theirs', status: 'IN_PROGRESS', claimedAt: old },
    });

    await expect(reclaimStaleKeywords(db, 60, new Date(), { organizationId: ORG_A })).resolves.toBe(
      1,
    );
    await expect(db.keyword.findUniqueOrThrow({ where: { id: mine.id } })).resolves.toMatchObject({
      status: 'QUEUED',
    });
    await expect(db.keyword.findUniqueOrThrow({ where: { id: theirs.id } })).resolves.toMatchObject(
      { status: 'IN_PROGRESS' },
    );
  });
});

describe('requeueKeyword', () => {
  it('moves a SKIPPED keyword back to QUEUED and audits it in its organisation', async () => {
    await seedKeywords(1);
    const claimed = await claimNextKeyword(db, siteId, ORG_A);
    if (!claimed) throw new Error('expected a claim');
    await releaseKeyword(db, claimed.id, 'SKIPPED', ORG_A);

    await expect(requeueKeyword(db, admin, claimed.id)).resolves.toBe(true);
    await expect(
      db.keyword.findUniqueOrThrow({ where: { id: claimed.id } }),
    ).resolves.toMatchObject({ status: 'QUEUED' });
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'keyword.requeued' } });
    expect(audit).toMatchObject({ organizationId: ORG_A, brandId });
  });

  it('is a no-op on a keyword that is not SKIPPED', async () => {
    await seedKeywords(1);
    const keyword = await db.keyword.findFirstOrThrow();
    await expect(requeueKeyword(db, admin, keyword.id)).resolves.toBe(false);
  });

  it("treats another organisation's keyword as missing", async () => {
    await seedKeywords(1, { status: 'SKIPPED' });
    const b = await seedOrgB();
    const keyword = await db.keyword.findFirstOrThrow();
    await expect(requeueKeyword(db, b.actor, keyword.id)).resolves.toBe(false);
    await expect(
      db.keyword.findUniqueOrThrow({ where: { id: keyword.id } }),
    ).resolves.toMatchObject({ status: 'SKIPPED' });
  });

  it('records a system requeue with a null actorId (AuditLog FK safety)', async () => {
    await seedKeywords(1);
    const claimed = await claimNextKeyword(db, siteId, ORG_A);
    if (!claimed) throw new Error('expected a claim');
    await releaseKeyword(db, claimed.id, 'SKIPPED', ORG_A);

    await expect(requeueKeyword(db, systemActorFor(ORG_A), claimed.id)).resolves.toBe(true);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'keyword.requeued' } });
    expect(audit.actorId).toBeNull();
    expect(audit.actorType).toBe('system');
  });
});

describe('recordKeywordSkipped', () => {
  it("audits in the keyword's organisation and refuses another organisation's actor", async () => {
    await seedKeywords(1);
    await seedOrgB();
    const keyword = await db.keyword.findFirstOrThrow();

    await expect(
      recordKeywordSkipped(db, systemActorFor(ORG_B), keyword.id, 'boom'),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    await recordKeywordSkipped(db, systemActorFor(ORG_A), keyword.id, 'boom');

    const rows = await db.auditLog.findMany({ where: { action: 'keyword.autopilotFailed' } });
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ organizationId: ORG_A, brandId, actorType: 'system' });
  });
});

describe('listAutopilotSites', () => {
  it('includes only ACTIVE, autopilot-enabled sites that have a style guide', async () => {
    await db.site.create({
      data: {
        brandId,
        name: 'No style guide',
        baseUrl: 'https://a.example.com',
        autopilotEnabled: true,
      },
    });
    await db.site.create({
      data: {
        brandId,
        name: 'Autopilot off',
        baseUrl: 'https://b.example.com',
        styleGuide: { create: { systemPrompt: 'x' } },
      },
    });
    await db.site.create({
      data: {
        brandId,
        name: 'Paused',
        baseUrl: 'https://c.example.com',
        status: 'PAUSED',
        autopilotEnabled: true,
        styleGuide: { create: { systemPrompt: 'x' } },
      },
    });

    const sites = await listAutopilotSites(db, ORG_A);
    expect(sites.map((s) => s.name)).toEqual(['Blog']);
  });

  it("lists only the organisation's own sites", async () => {
    await seedOrgB();
    await expect(listAutopilotSites(db, ORG_A)).resolves.toMatchObject([{ name: 'Blog' }]);
    await expect(listAutopilotSites(db, ORG_B)).resolves.toMatchObject([{ name: 'B blog' }]);
  });

  it('surfaces sites blocked purely by a missing style guide', async () => {
    await db.site.create({
      data: {
        brandId,
        name: 'Needs guide',
        baseUrl: 'https://a.example.com',
        autopilotEnabled: true,
      },
    });
    const blocked = await listAutopilotSitesBlockedOnStyleGuide(db, ORG_A);
    expect(blocked.map((s) => s.name)).toEqual(['Needs guide']);
    await expect(listAutopilotSitesBlockedOnStyleGuide(db, ORG_B)).resolves.toEqual([]);
  });

  it('exposes the per-site weekly override', async () => {
    await db.site.update({ where: { id: siteId }, data: { autopilotArticlesPerWeek: 9 } });
    const [site] = await listAutopilotSites(db, ORG_A);
    expect(site?.articlesPerWeek).toBe(9);
  });
});

describe('listAutopilotOrganizations', () => {
  it('lists every organisation with an eligible site for the cron', async () => {
    await seedOrgB();
    await createTestBrand(db, { organizationId: 'org_idle' });
    await expect(listAutopilotOrganizations(db)).resolves.toEqual([ORG_A, ORG_B]);
  });

  it("narrows a manual run to the named site's or the requesting user's organisation", async () => {
    const b = await seedOrgB();
    await expect(listAutopilotOrganizations(db, { siteId: b.siteId })).resolves.toEqual([ORG_B]);
    await expect(
      listAutopilotOrganizations(db, { actorId: admin.id, siteId: undefined }),
    ).resolves.toEqual([ORG_A]);
    await expect(listAutopilotOrganizations(db, { actorId: 'nobody' })).resolves.toEqual([]);
    await expect(listAutopilotOrganizations(db, { siteId: 'missing' })).resolves.toEqual([]);
  });

  it('refuses a request whose site and user are in different organisations', async () => {
    const b = await seedOrgB();
    await expect(
      listAutopilotOrganizations(db, { siteId: b.siteId, actorId: admin.id }),
    ).rejects.toBeInstanceOf(EventTenantMismatchError);
  });
});

describe('loadSiteThroughput', () => {
  it('counts articles in the window, the newest of any age, and unreviewed work', async () => {
    const old = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
    const recent = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
    const k1 = await db.keyword.create({ data: { siteId, term: 'a', status: 'DONE' } });
    const k2 = await db.keyword.create({ data: { siteId, term: 'b', status: 'DONE' } });
    await db.article.create({
      data: { siteId, keywordId: k1.id, status: 'PUBLISHED', createdAt: old },
    });
    await db.article.create({
      data: { siteId, keywordId: k2.id, status: 'PENDING_REVIEW', createdAt: recent },
    });
    await db.keyword.createMany({
      data: [
        { siteId, term: 'queued-1' },
        { siteId, term: 'queued-2' },
      ],
    });

    const map = await loadSiteThroughput(db, ORG_A, [siteId], rollingWindowStart(new Date()));
    const entry = map.get(siteId);

    expect(entry?.articlesInWindow).toBe(1); // the 30-day-old one is outside
    expect(entry?.lastArticleAt?.getTime()).toBe(recent.getTime()); // unwindowed
    expect(entry?.unreviewed).toBe(1);
    expect(entry?.queuedKeywords).toBe(2);
  });

  it('reports zeroes for a site with no activity rather than omitting it', async () => {
    const map = await loadSiteThroughput(db, ORG_A, [siteId], rollingWindowStart(new Date()));
    expect(map.get(siteId)).toEqual({
      siteId,
      articlesInWindow: 0,
      lastArticleAt: null,
      unreviewed: 0,
      queuedKeywords: 0,
      inProgress: 0,
    });
  });

  it('does not count a queued keyword that already has an article', async () => {
    const k = await db.keyword.create({ data: { siteId, term: 'used' } });
    await db.article.create({ data: { siteId, keywordId: k.id, status: 'PENDING_REVIEW' } });
    const map = await loadSiteThroughput(db, ORG_A, [siteId], rollingWindowStart(new Date()));
    expect(map.get(siteId)?.queuedKeywords).toBe(0);
  });

  it("drops another organisation's site ids instead of reporting them", async () => {
    const b = await seedOrgB();
    const map = await loadSiteThroughput(
      db,
      ORG_A,
      [siteId, b.siteId],
      rollingWindowStart(new Date()),
    );
    expect([...map.keys()]).toEqual([siteId]);
  });
});

describe('planAutopilotTick', () => {
  const now = new Date();

  // Without a key the tick stops first. These tests are about what comes after.
  beforeEach(() => vi.stubEnv('OPENROUTER_API_KEY', 'sk-or-test'));
  afterEach(() => vi.unstubAllEnvs());

  async function enableAutopilot(organizationId: string, monthlyBudget = 0): Promise<void> {
    await setSetting(db, 'autopilot_enabled', true, organizationId);
    // The default run window is always open, so the test does not depend on the clock.
    await setSetting(db, 'monthly_budget_usd', monthlyBudget, organizationId);
  }

  it("uses only the organisation's own settings and sites", async () => {
    const b = await seedOrgB();
    await enableAutopilot(ORG_B);

    const a = await planAutopilotTick(db, ORG_A, { now });
    expect(a).toMatchObject({ organizationId: ORG_A, skipped: 'autopilot_enabled is false' });

    const planB = await planAutopilotTick(db, ORG_B, { now });
    expect(planB.skipped).toBeNull();
    expect(planB.sites.map((s) => s.siteId)).toEqual([b.siteId]);
    // An empty buffer asks discovery to top it up.
    expect(planB.sites[0]?.requestDiscovery).toBe(true);
  });

  it('pauses an organisation over its budget without stopping another one', async () => {
    const b = await seedOrgB();
    await enableAutopilot(ORG_A, 10);
    await enableAutopilot(ORG_B, 10);
    await db.usageRecord.create({
      data: {
        organizationId: ORG_A,
        brandId,
        model: 'm',
        purpose: 'draft',
        costUsd: 20,
      },
    });

    const planA = await planAutopilotTick(db, ORG_A, { now });
    expect(planA).toMatchObject({ skipped: 'budget_reserve_reached', budget: { spent: 20 } });
    expect(planA.sites).toEqual([]);

    const planB = await planAutopilotTick(db, ORG_B, { now });
    expect(planB.skipped).toBeNull();
    expect(planB.budget).toMatchObject({ spent: 0 });
    expect(planB.sites.map((s) => s.siteId)).toEqual([b.siteId]);
  });

  it("reclaims only the organisation's own stale claims", async () => {
    const b = await seedOrgB();
    await enableAutopilot(ORG_A);
    const old = new Date(now.getTime() - 24 * 60 * 60_000);
    const theirs = await db.keyword.create({
      data: { siteId: b.siteId, term: 'theirs', status: 'IN_PROGRESS', claimedAt: old },
    });
    await db.keyword.create({
      data: { siteId, term: 'mine', status: 'IN_PROGRESS', claimedAt: old },
    });

    const plan = await planAutopilotTick(db, ORG_A, { now });
    expect(plan.reclaimed).toBe(1);
    await expect(db.keyword.findUniqueOrThrow({ where: { id: theirs.id } })).resolves.toMatchObject(
      { status: 'IN_PROGRESS' },
    );
  });

  it("ignores a requested site that is not the organisation's", async () => {
    const b = await seedOrgB();
    await enableAutopilot(ORG_A);
    const plan = await planAutopilotTick(db, ORG_A, { now, siteId: b.siteId });
    expect(plan.skipped).toBe('no eligible sites');
  });
});

describe('review digest data', () => {
  it('lists, marks and addresses each organisation separately', async () => {
    const b = await seedOrgB();
    await createTestUser(db, {
      email: 'editor@b.test.local',
      role: 'EDITOR',
      organizationId: ORG_B,
    });
    await createTestUser(db, {
      email: 'viewer@b.test.local',
      role: 'VIEWER',
      organizationId: ORG_B,
    });
    const kA = await db.keyword.create({ data: { siteId, term: 'a', status: 'DONE' } });
    const kB = await db.keyword.create({ data: { siteId: b.siteId, term: 'b', status: 'DONE' } });
    const mine = await db.article.create({
      data: { siteId, keywordId: kA.id, status: 'PENDING_REVIEW', title: 'Mine' },
    });
    const theirs = await db.article.create({
      data: { siteId: b.siteId, keywordId: kB.id, status: 'PENDING_REVIEW', title: 'Theirs' },
    });

    await expect(listOrganizationsAwaitingReview(db)).resolves.toEqual([ORG_A, ORG_B]);
    await expect(listUnnotifiedForReview(db, ORG_A)).resolves.toMatchObject([{ id: mine.id }]);
    await expect(listUnnotifiedForReview(db, ORG_B)).resolves.toMatchObject([{ id: theirs.id }]);

    await expect(resolveDigestRecipients(db, ORG_A, [])).resolves.toEqual(['admin@test.local']);
    await expect(resolveDigestRecipients(db, ORG_B, [])).resolves.toEqual([
      'admin@b.test.local',
      'editor@b.test.local',
    ]);
    await expect(resolveDigestRecipients(db, ORG_B, ['ops@b.test.local'])).resolves.toEqual([
      'ops@b.test.local',
    ]);

    // Marking with the wrong organisation touches nothing.
    await expect(markReviewNotified(db, ORG_A, [theirs.id])).resolves.toBe(0);
    await expect(markReviewNotified(db, ORG_A, [mine.id])).resolves.toBe(1);
    await expect(listOrganizationsAwaitingReview(db)).resolves.toEqual([ORG_B]);
  });
});

describe('resolveEventTenant', () => {
  it('reads the organisation from every kind of entity', async () => {
    await seedKeywords(1);
    const keyword = await db.keyword.findFirstOrThrow();
    const article = await db.article.create({
      data: { siteId, keywordId: keyword.id, status: 'PENDING_REVIEW' },
    });
    const campaign = await db.campaign.create({ data: { brandId, title: 'C', plan: {} } });
    const asset = await db.mediaAsset.create({
      data: {
        brandId,
        kind: 'CAROUSEL',
        title: 'A',
        templateId: 't',
        aspectRatio: '4:5',
        spec: {},
        copy: {},
        aiDisclosure: {},
      },
    });

    const withSite = { organizationId: ORG_A, brandId, siteId };
    const withoutSite = { organizationId: ORG_A, brandId, siteId: null };
    await expect(resolveEventTenant(db, { kind: 'site', id: siteId })).resolves.toEqual(withSite);
    await expect(resolveEventTenant(db, { kind: 'keyword', id: keyword.id })).resolves.toEqual(
      withSite,
    );
    await expect(resolveEventTenant(db, { kind: 'article', id: article.id })).resolves.toEqual(
      withSite,
    );
    await expect(resolveEventTenant(db, { kind: 'brand', id: brandId })).resolves.toEqual(
      withoutSite,
    );
    await expect(resolveEventTenant(db, { kind: 'campaign', id: campaign.id })).resolves.toEqual(
      withoutSite,
    );
    await expect(resolveEventTenant(db, { kind: 'asset', id: asset.id })).resolves.toEqual(
      withoutSite,
    );
    await expect(resolveEventTenant(db, { kind: 'asset', id: 'gone' })).resolves.toBeNull();
  });

  it('fails loudly when the payload names a different organisation, brand or site', async () => {
    const b = await seedOrgB();
    await expect(
      resolveEventTenant(db, { kind: 'brand', id: brandId }, { organizationId: ORG_B }),
    ).rejects.toBeInstanceOf(EventTenantMismatchError);
    await expect(
      resolveEventTenant(
        db,
        { kind: 'brand', id: brandId },
        { organizationId: ORG_A, brandId: b.brandId },
      ),
    ).rejects.toBeInstanceOf(EventTenantMismatchError);
    await seedKeywords(1);
    const keyword = await db.keyword.findFirstOrThrow();
    await expect(
      resolveEventTenant(db, { kind: 'keyword', id: keyword.id }, { siteId: b.siteId }),
    ).rejects.toBeInstanceOf(EventTenantMismatchError);
    await expect(
      resolveEventTenant(db, { kind: 'brand', id: brandId }, { organizationId: ORG_A, brandId }),
    ).resolves.toMatchObject({ organizationId: ORG_A });
  });
});
