import { describe, it, expect } from 'vitest';
import type { Db } from '../db/types';
import {
  BudgetExceededError,
  assertWithinBudget,
  computeTextCostUsd,
  mapOpenRouterUsage,
  monthStartUtc,
} from './usage';

describe('mapOpenRouterUsage', () => {
  it('splits fresh vs cached input tokens', () => {
    expect(
      mapOpenRouterUsage({
        prompt_tokens: 1000,
        completion_tokens: 400,
        prompt_tokens_details: { cached_tokens: 250 },
      }),
    ).toEqual({ inputTokens: 750, outputTokens: 400, cachedTokens: 250 });
  });

  it('defaults missing/absent usage to zero', () => {
    expect(mapOpenRouterUsage(undefined)).toEqual({
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 0,
    });
    expect(mapOpenRouterUsage({ prompt_tokens: 10 })).toEqual({
      inputTokens: 10,
      outputTokens: 0,
      cachedTokens: 0,
    });
  });
});

describe('computeTextCostUsd', () => {
  const pricing = {
    'm/sonnet': { inputPerMTok: 3, outputPerMTok: 15, cacheReadPerMTok: 0.3 },
    'm/no-cache': { inputPerMTok: 3, outputPerMTok: 15 },
  };

  it('prices input, output, and cached tokens', () => {
    // (1_000_000*3 + 1_000_000*15 + 1_000_000*0.3) / 1e6 = 18.3
    const cost = computeTextCostUsd(pricing, 'm/sonnet', {
      inputTokens: 1_000_000,
      outputTokens: 1_000_000,
      cachedTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(18.3, 6);
  });

  it('falls back to the input rate for cached tokens when no cache price', () => {
    const cost = computeTextCostUsd(pricing, 'm/no-cache', {
      inputTokens: 0,
      outputTokens: 0,
      cachedTokens: 1_000_000,
    });
    expect(cost).toBeCloseTo(3, 6);
  });

  it('prefers what the provider says it charged', () => {
    const usage = mapOpenRouterUsage({ prompt_tokens: 10, completion_tokens: 5, cost: 0.0123 });
    expect(computeTextCostUsd(pricing, 'm/sonnet', usage)).toBe(0.0123);
    expect(computeTextCostUsd(pricing, 'm/unknown', usage)).toBe(0.0123);
  });

  it('returns 0 for an unknown model (degrades, never throws)', () => {
    expect(
      computeTextCostUsd(pricing, 'm/unknown', {
        inputTokens: 999,
        outputTokens: 999,
        cachedTokens: 0,
      }),
    ).toBe(0);
  });
});

describe('monthStartUtc', () => {
  it('returns the first instant of the current UTC month', () => {
    const start = monthStartUtc(new Date('2026-06-19T13:45:00Z'));
    expect(start.toISOString()).toBe('2026-06-01T00:00:00.000Z');
  });
});

describe('assertWithinBudget', () => {
  const dbWithAssetSpend = (spent: number) =>
    ({
      setting: { findMany: async () => [{ key: 'per_asset_cost_ceiling_usd', value: 1 }] },
      usageRecord: {
        aggregate: async ({ where }: { where: { assetId?: string } }) => ({
          _sum: { costUsd: where.assetId ? spent : 0 },
        }),
      },
    }) as unknown as Db;
  const scope = { organizationId: 'org_1', assetId: 'ast_1' };

  it('refuses a call whose expected price would cross the ceiling', async () => {
    const db = dbWithAssetSpend(0.6);
    await expect(assertWithinBudget(db, scope)).resolves.toBeUndefined();
    await expect(assertWithinBudget(db, { ...scope, plannedUsd: 0.4 })).resolves.toBeUndefined();
    await expect(assertWithinBudget(db, { ...scope, plannedUsd: 0.5 })).rejects.toThrow(
      /costs about \$0\.50/,
    );
  });
});

describe('BudgetExceededError', () => {
  it('carries scope, limit, and spend', () => {
    const e = new BudgetExceededError('monthly', 50, 51.2);
    expect(e.name).toBe('BudgetExceededError');
    expect(e.scope).toBe('monthly');
    expect(e.limitUsd).toBe(50);
    expect(e.spentUsd).toBe(51.2);
    expect(e.message).toContain('Monthly AI budget');
  });
});
