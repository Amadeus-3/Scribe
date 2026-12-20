import type { PrismaClient } from '@prisma/client';
import { describe, expect, it, vi } from 'vitest';
import { evaluateAssetQa } from '../assets/asset-qa';
import { defaultBrandKitSnapshot } from '../brand/schemas';
import { BudgetExceededError, assertWithinBudget } from '../cost/usage';
import { CrossTenantAccessError } from '../tenancy/scope';
import { buildRepurposeBriefFromArticle } from './brief-generator';
import {
  evaluateCampaignAutopilotPacing,
  fanOutCampaignAssets,
  getCampaign,
  saveCampaignBrief,
} from './campaign-service';

const editorActor = { id: 'usr_ed', role: 'EDITOR' as const, organizationId: 'org_1' };

describe('campaign/service, facts traceability, pacing & budgets', () => {
  it('builds a valid CampaignBrief from a published article including BrandKit proof points', () => {
    const kit = defaultBrandKitSnapshot();
    kit.context.proofPoints = [
      { claim: '1,200 teams use Acme', sourceUrl: 'https://example.com/customers' },
    ];
    const brief = buildRepurposeBriefFromArticle({
      title: 'How to Price B2B SaaS',
      metaDescription: 'Clear value metrics beat arbitrary seat tiers.',
      contentMarkdown: '## Value Metrics\n\n## Packaging Tiers\n\n## Annual Discounts\n',
      brandKit: kit,
    });
    expect(brief.keyPoints).toHaveLength(3);
    expect(brief.facts[0]?.id).toBe('brand_fact_1');

    // Facts traceability catches invented numbers not tied to brief.facts
    const qa = evaluateAssetQa({
      kind: 'POST',
      formatProfiles: ['instagram_feed'],
      brandKit: kit,
      briefFacts: brief.facts,
      spec: {
        layout: 'stat',
        statValue: '99%',
        statLabel: 'Invented growth stat',
        factIds: [],
        colorScheme: 'light',
        altText: 'Stat graphic',
      },
      copy: { instagram_feed: { caption: 'Hello', hashtags: ['#saas'] } },
    });
    expect(qa.issues.some((i) => i.code === 'unreferenced_fact')).toBe(true);
  });

  it('enforces cross-brand 404 isolation on getCampaign', async () => {
    const mockDb = {
      campaign: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'cmp_1',
          brandId: 'brd_other',
          brand: { organizationId: 'org_1' },
        }),
      },
    } as unknown as PrismaClient;

    const result = await getCampaign(mockDb, editorActor, 'cmp_1', {
      brandId: 'brd_mine',
    });
    expect(result).toBeNull();
    expect(CrossTenantAccessError).toBeDefined();
  });

  it('hides and refuses to change another organisation’s campaign', async () => {
    const update = vi.fn();
    const mockDb = {
      campaign: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'cmp_1',
          brandId: 'brd_1',
          brand: { organizationId: 'org_2' },
        }),
        update,
      },
      $transaction: vi.fn(),
    } as unknown as PrismaClient;

    expect(await getCampaign(mockDb, editorActor, 'cmp_1')).toBeNull();
    const adminActor = { ...editorActor, role: 'ADMIN' as const };
    await expect(
      saveCampaignBrief(mockDb, adminActor, 'cmp_1', {
        topic: 'x',
        angle: 'x',
        audience: 'x',
        coreMessage: 'x',
        keyPoints: ['x', 'y', 'z'],
        cta: { text: 'x' },
        facts: [],
      }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    await expect(fanOutCampaignAssets(mockDb, adminActor, 'cmp_1')).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );
    await expect(
      getCampaign(mockDb, editorActor, 'cmp_1', { organizationId: 'org_2' }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
    expect(update).not.toHaveBeenCalled();
  });

  it('respects autopilot backlog caps when evaluating campaign pacing', async () => {
    const mockDb = {
      setting: {
        findMany: vi.fn().mockResolvedValue([
          { key: 'autopilot_campaigns_per_week', value: 2 },
          { key: 'autopilot_max_unreviewed', value: 3 },
        ]),
      },
      campaign: {
        count: vi.fn().mockResolvedValue(0),
        findFirst: vi.fn().mockResolvedValue(null),
      },
      mediaAsset: { count: vi.fn().mockResolvedValue(3) },
      keyword: { count: vi.fn().mockResolvedValue(5) },
      brand: { findUnique: vi.fn().mockResolvedValue({ id: 'brd_1', organizationId: 'org_1' }) },
    } as unknown as PrismaClient;

    const decision = await evaluateCampaignAutopilotPacing(
      mockDb,
      'brd_1',
      'org_1',
      new Date('2026-12-13T12:00:00Z'),
    );
    expect(decision.slots).toBe(0);
    expect(decision.reason).toBe('unreviewed_backlog_full');
    // Every count stays inside the organisation, not just the brand id.
    expect(mockDb.mediaAsset.count).toHaveBeenCalledWith({
      where: expect.objectContaining({ brand: { organizationId: 'org_1' }, brandId: 'brd_1' }),
    });

    // A brand of another organisation is not paced with this one's settings.
    await expect(
      evaluateCampaignAutopilotPacing(mockDb, 'brd_1', 'org_2', new Date('2026-12-13T12:00:00Z')),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
  });

  it('blocks spend above per_campaign_cost_ceiling_usd and per_asset_cost_ceiling_usd', async () => {
    // org_1 plays the platform workspace with no platform-wide total, so the
    // mocked sums below are only the monthly, campaign and asset checks.
    vi.stubEnv('PLATFORM_ORGANIZATION_ID', 'org_1');
    vi.stubEnv('PLATFORM_MONTHLY_BUDGET_USD', '0');
    const mockDb = {
      setting: {
        findMany: vi.fn().mockResolvedValue([
          { key: 'monthly_budget_usd', value: 50 },
          { key: 'per_campaign_cost_ceiling_usd', value: 5 },
          { key: 'per_asset_cost_ceiling_usd', value: 1 },
        ]),
      },
      usageRecord: {
        aggregate: vi
          .fn()
          // monthly check -> $2
          .mockResolvedValueOnce({ _sum: { costUsd: 2 } })
          // campaign check -> $5.50 >= $5
          .mockResolvedValueOnce({ _sum: { costUsd: 5.5 } })
          // 2nd assertWithinBudget call: monthly -> $2
          .mockResolvedValueOnce({ _sum: { costUsd: 2 } })
          // asset check -> $1.20 >= $1
          .mockResolvedValueOnce({ _sum: { costUsd: 1.2 } }),
      },
    } as unknown as PrismaClient;

    await expect(
      assertWithinBudget(mockDb, { organizationId: 'org_1', campaignId: 'cmp_1' }),
    ).rejects.toThrow(BudgetExceededError);

    await expect(
      assertWithinBudget(mockDb, { organizationId: 'org_1', assetId: 'ast_1' }),
    ).rejects.toThrow(BudgetExceededError);
    vi.unstubAllEnvs();
  });
});
