import { describe, it, expect, vi } from 'vitest';
import { SettingsSchema, DEFAULT_SETTINGS, getSettings, setSetting } from './settings';
import type { Db } from '../db/types';

describe('settings schema + defaults', () => {
  it('seeds the budget + model defaults', () => {
    expect(DEFAULT_SETTINGS.monthly_budget_usd).toBe(50);
    expect(DEFAULT_SETTINGS.per_article_cost_ceiling_usd).toBe(2);
    expect(DEFAULT_SETTINGS.textGeneration.provider).toBe('openrouter');
    expect(DEFAULT_SETTINGS.models.qa).toContain('anthropic');
    expect(DEFAULT_SETTINGS.imageGeneration.model).toBe('gemini-3.1-flash-image');
    expect(DEFAULT_SETTINGS.openrouter.modelCatalog).toEqual([]);
    expect(DEFAULT_SETTINGS.pricing['~anthropic/claude-sonnet-latest']?.inputPerMTok).toBe(3);
  });

  it('rejects invalid values', () => {
    expect(() => SettingsSchema.shape.monthly_budget_usd.parse(-1)).toThrow();
    expect(() => SettingsSchema.shape.keyword_buffer_target.parse(0)).toThrow();
  });
});

describe('getSettings', () => {
  it('parses stored keys for the organization and fills defaults for absent ones', async () => {
    const findMany = vi.fn().mockResolvedValue([{ key: 'monthly_budget_usd', value: 120 }]);
    const db = {
      setting: { findMany },
    } as unknown as Db;
    const settings = await getSettings(db, 'org_1');
    expect(findMany).toHaveBeenCalledWith({ where: { organizationId: 'org_1' } });
    expect(settings.monthly_budget_usd).toBe(120);
    expect(settings.keyword_buffer_target).toBe(20);
  });

  it('ignores rows left behind by settings that no longer exist', async () => {
    const findMany = vi.fn().mockResolvedValue([
      { key: 'briefs_per_run', value: 9 },
      { key: 'max_regen', value: 4 },
    ]);
    const settings = await getSettings({ setting: { findMany } } as unknown as Db, 'org_1');
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe('setSetting', () => {
  it('validates then upserts scoped by organizationId', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const orgUpsert = vi.fn().mockResolvedValue({});
    const db = { setting: { upsert }, organization: { upsert: orgUpsert } } as unknown as Db;
    const value = await setSetting(db, 'monthly_budget_usd', 75);
    expect(value).toBe(75);
    expect(orgUpsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith({
      where: { organizationId_key: { organizationId: 'org_default', key: 'monthly_budget_usd' } },
      create: { organizationId: 'org_default', key: 'monthly_budget_usd', value: 75 },
      update: { value: 75 },
    });

    await setSetting(db, 'monthly_budget_usd', 95, 'org_custom');
    expect(upsert).toHaveBeenLastCalledWith({
      where: { organizationId_key: { organizationId: 'org_custom', key: 'monthly_budget_usd' } },
      create: { organizationId: 'org_custom', key: 'monthly_budget_usd', value: 95 },
      update: { value: 95 },
    });
  });

  it('throws on an invalid value before writing', async () => {
    const upsert = vi.fn();
    const db = { setting: { upsert } } as unknown as Db;
    await expect(setSetting(db, 'keyword_buffer_target', -5)).rejects.toThrow();
    expect(upsert).not.toHaveBeenCalled();
  });
});
