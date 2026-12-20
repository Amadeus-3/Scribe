import { describe, it, expect, beforeAll, afterAll, beforeEach } from 'vitest';
import { createTestBrand, getTestPrisma, truncateAll } from '../test/db';
import { systemActorFor } from '../auth/system-actor';
import { BudgetExceededError } from '../cost/usage';
import { setSetting } from '../domain/settings';
import type { DiscoveryFetch, KeywordSource } from '../keyword-sources/types';
import { CrossTenantAccessError } from '../tenancy/scope';
import {
  enqueueDiscoveredKeywords,
  listDiscoveryOrganizations,
  listDiscoverySites,
  runSiteDiscovery,
} from './keyword-discovery-service';

const db = getTestPrisma();

const ORG_A = 'org_default';
const ORG_B = 'org_b';

const source: KeywordSource = {
  id: 'llm_web',
  isEnabled: () => true,
  discover: async () => [{ term: 'discovered topic', source: 'llm_web', score: 0.7 }],
};
// Never reached by the mock source; present so no real network is possible.
const fetchFn: DiscoveryFetch = async () => ({
  ok: true,
  status: 200,
  statusText: 'OK',
  json: async () => ({}),
  text: async () => '',
});

async function createSite(
  organizationId: string,
  name: string,
  over: { discoveryEnabled?: boolean; status?: 'ACTIVE' | 'PAUSED' } = {},
): Promise<{ id: string; brandId: string }> {
  const brand = await createTestBrand(db, { organizationId });
  return db.site.create({
    data: {
      brandId: brand.id,
      name,
      baseUrl: `https://${name}.example.com`,
      discoveryEnabled: over.discoveryEnabled ?? true,
      status: over.status ?? 'ACTIVE',
      styleGuide: { create: { systemPrompt: 'Write well.', topicPillars: ['espresso'] } },
    },
    select: { id: true, brandId: true },
  });
}

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
});

describe('weekly discovery targets', () => {
  it("lists each organisation's own opted-in, active sites", async () => {
    const a = await createSite(ORG_A, 'a');
    await createSite(ORG_A, 'a-off', { discoveryEnabled: false });
    await createSite(ORG_A, 'a-paused', { status: 'PAUSED' });
    const b = await createSite(ORG_B, 'b');
    await createSite('org_idle', 'idle', { discoveryEnabled: false });

    await expect(listDiscoveryOrganizations(db)).resolves.toEqual([ORG_A, ORG_B]);
    await expect(listDiscoverySites(db, ORG_A)).resolves.toEqual([a.id]);
    await expect(listDiscoverySites(db, ORG_B)).resolves.toEqual([b.id]);
  });
});

describe('runSiteDiscovery tenancy', () => {
  it("refuses another organisation's site and queues nothing", async () => {
    const a = await createSite(ORG_A, 'a');
    await createSite(ORG_B, 'b');

    await expect(
      runSiteDiscovery(db, systemActorFor(ORG_B), a.id, { sources: [source], fetchFn }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    await expect(db.keyword.count()).resolves.toBe(0);
  });

  it("checks the organisation's own budget, so one over budget does not stop another", async () => {
    const a = await createSite(ORG_A, 'a');
    const b = await createSite(ORG_B, 'b');
    await setSetting(db, 'monthly_budget_usd', 5, ORG_A);
    await setSetting(db, 'monthly_budget_usd', 5, ORG_B);
    await db.usageRecord.create({
      data: { organizationId: ORG_A, model: 'm', purpose: 'draft', costUsd: 10 },
    });

    await expect(
      runSiteDiscovery(db, systemActorFor(ORG_A), a.id, { sources: [source], fetchFn }),
    ).rejects.toBeInstanceOf(BudgetExceededError);

    const result = await runSiteDiscovery(db, systemActorFor(ORG_B), b.id, {
      sources: [source],
      fetchFn,
    });
    expect(result.created).toBe(1);
    await expect(db.keyword.findMany({ select: { siteId: true } })).resolves.toEqual([
      { siteId: b.id },
    ]);
    const audit = await db.auditLog.findFirstOrThrow({ where: { action: 'keywords.discovered' } });
    expect(audit).toMatchObject({ organizationId: ORG_B, brandId: b.brandId, actorType: 'system' });
  });
});

describe('enqueueDiscoveredKeywords tenancy', () => {
  it("refuses to queue keywords on another organisation's site", async () => {
    const a = await createSite(ORG_A, 'a');
    await expect(
      enqueueDiscoveredKeywords(db, systemActorFor(ORG_B), {
        siteId: a.id,
        keywords: [{ term: 'x', source: 'llm_web', score: 0.5 }],
      }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    await expect(db.keyword.count()).resolves.toBe(0);
    await expect(db.auditLog.count()).resolves.toBe(0);
  });
});
