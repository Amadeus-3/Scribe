import { describe, it, expect, vi } from 'vitest';
import { SettingsSchema, DEFAULT_SETTINGS, getSettings, setSetting } from './settings';
import type { Db } from '../db/types';

describe('settings schema + defaults', () => {
  it('seeds the budget + model defaults', () => {
    expect(DEFAULT_SETTINGS.monthly_budget_usd).toBe(50);
    expect(DEFAULT_SETTINGS.per_article_cost_ceiling_usd).toBe(2);
    expect(DEFAULT_SETTINGS.textGeneration.provider).toBe('openrouter');
    expect(DEFAULT_SETTINGS.models.qa).toContain('anthropic');
    expect(DEFAULT_SETTINGS.media_models.image.model).toBe('google/gemini-nano-banana-3');
    expect(DEFAULT_SETTINGS.openrouter.modelCatalog).toEqual([]);
    expect(DEFAULT_SETTINGS.pricing['~anthropic/claude-sonnet-latest']?.inputPerMTok).toBe(2);
  });

  it('knows every default model, so nothing runs unpriced before the first sync', () => {
    const { media_models: media, media_catalog: catalog, models, pricing } = DEFAULT_SETTINGS;
    for (const kind of ['image', 'voice', 'music', 'video'] as const) {
      expect(catalog[kind].map(({ id }) => id)).toContain(media[kind].model);
    }
    for (const model of Object.values(models)) expect(pricing[model]).toBeDefined();
  });

  it('gives organisations that saved their models before an idea model too', () => {
    const { models } = SettingsSchema.parse({
      models: { brief: 'a/brief', draft: 'a/draft', qa: 'a/qa' },
    });
    expect(models).toEqual({
      ideas: '~anthropic/claude-haiku-latest',
      brief: 'a/brief',
      draft: 'a/draft',
      qa: 'a/qa',
    });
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
      { key: 'imageGeneration', value: { provider: 'gemini', model: 'gemini-3-pro-image' } },
      { key: 'tts_provider', value: 'elevenlabs' },
    ]);
    const settings = await getSettings({ setting: { findMany } } as unknown as Db, 'org_1');
    expect(settings).toEqual(DEFAULT_SETTINGS);
  });
});

describe('setSetting', () => {
  it('validates then upserts scoped by organizationId', async () => {
    const upsert = vi.fn().mockResolvedValue({});
    const db = { setting: { upsert } } as unknown as Db;
    const value = await setSetting(db, 'monthly_budget_usd', 75, 'org_default');
    expect(value).toBe(75);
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
    await expect(setSetting(db, 'keyword_buffer_target', -5, 'org_default')).rejects.toThrow();
    expect(upsert).not.toHaveBeenCalled();
  });
});
