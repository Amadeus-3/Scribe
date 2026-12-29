import { z } from 'zod';
import type { Prisma } from '@prisma/client';
import type { Db } from '../db/types';
import { DEFAULT_MEDIA_CATALOG, MediaCatalogSchema, RECOMMENDED_MODELS } from '../ai/media-models';

/** Suggests campaigns. Picked in a trial on 2026-12-29: specific ideas for about half a cent. */
const IDEAS_MODEL = '~anthropic/claude-haiku-latest';

/**
 * Non-secret operational config lives in the Setting table so it changes without
 * a deploy (Spec §12, §7.4). Each key is one Setting row (key + Json value),
 * validated through this schema before read/write (Spec §5.1). Missing keys fall
 * back to the seeded defaults below.
 *
 * Model IDs and pricing are config, not hardcoded constants in pipeline code
 * (Spec §7.2, §7.4) — edit them in the Settings UI.
 */
export const SettingsSchema = z.object({
  // Budget guardrails (Decision §18.7, Plan §14.3–14.4)
  monthly_budget_usd: z.number().nonnegative().default(50),
  per_article_cost_ceiling_usd: z.number().nonnegative().default(2),
  per_campaign_cost_ceiling_usd: z.number().nonnegative().default(5),
  // Room for a reel with a moving picture (up to about $1) and two rewrites.
  per_asset_cost_ceiling_usd: z.number().nonnegative().default(3),
  campaign_image_pool_size: z.number().int().min(1).max(16).default(6),

  // Multi-media campaign autopilot & rendering (Plan §14.4)
  autopilot_campaigns_per_week: z.number().int().nonnegative().max(50).default(2),
  autopilot_format_mix: z
    .object({
      POST: z.number().int().nonnegative().max(10).default(3),
      CAROUSEL: z.number().int().nonnegative().max(5).default(1),
      STORY: z.number().int().nonnegative().max(5).default(1),
      SLIDES: z.number().int().nonnegative().max(5).default(0),
      REEL: z.number().int().nonnegative().max(5).default(1),
    })
    .default({ POST: 3, CAROUSEL: 1, STORY: 1, SLIDES: 0, REEL: 1 }),
  render_max_concurrency: z.number().int().positive().max(8).default(1),
  reel_max_seconds: z.number().int().min(15).max(90).default(60),
  media_retention_days_unapproved: z.number().int().positive().max(365).default(30),

  // How many keywords a discovery run may add
  keyword_buffer_target: z.number().int().positive().default(20),

  // Trending-topic discovery: opt-in weekly cron (per-site flag also required).
  discovery_cron_enabled: z.boolean().default(false),

  // ── Autopilot ──────────────────────────────────────────────────────────────
  // The tick cron is fixed (Inngest cron strings are static and only take effect
  // on re-registration); ALL cadence is read from these keys at runtime so it
  // stays editable from the dashboard. See pipeline/pacing.ts.
  // Everything here ships off or conservative, like discovery_cron_enabled.
  autopilot_enabled: z.boolean().default(false),
  /** Target articles per site per rolling 7 days. 0 pauses that site. */
  autopilot_articles_per_week: z.number().int().nonnegative().max(100).default(3),
  /** 0 derives an even spacing from autopilot_articles_per_week. */
  autopilot_min_spacing_minutes: z.number().int().nonnegative().default(0),
  /** Cap on PENDING_REVIEW + CHANGES_REQUESTED. 0 = unlimited. */
  autopilot_max_unreviewed: z.number().int().nonnegative().default(5),
  autopilot_max_concurrent_drafts: z.number().int().positive().max(5).default(1),
  autopilot_max_inline_images: z.number().int().nonnegative().max(10).default(4),
  /** Percent of the monthly budget held back for human-triggered work. */
  autopilot_budget_reserve_pct: z.number().min(0).max(90).default(10),
  autopilot_generate_hero_image: z.boolean().default(true),
  autopilot_generate_inline_images: z.boolean().default(true),
  autopilot_assign_taxonomy: z.boolean().default(true),
  /** Claims older than this are treated as orphaned by a crashed worker. */
  autopilot_stale_claim_minutes: z.number().int().positive().default(60),
  /** Below this many claimable keywords, the tick requests discovery. */
  autopilot_keyword_buffer_low_water: z.number().int().nonnegative().default(5),
  autopilot_run_window: z
    .object({
      /** 0=Sun..6=Sat. Empty means every day. */
      daysOfWeek: z.array(z.number().int().min(0).max(6)).default([]),
      startHour: z.number().int().min(0).max(23).default(0),
      endHour: z.number().int().min(1).max(24).default(24),
      /** Fixed offset in minutes, so no tz database is needed. */
      timezoneOffsetMinutes: z.number().int().min(-840).max(840).default(0),
    })
    .default({ daysOfWeek: [], startHour: 0, endHour: 24, timezoneOffsetMinutes: 0 }),

  // ── Review digest ──────────────────────────────────────────────────────────
  review_digest_enabled: z.boolean().default(false),
  review_digest_hour_utc: z.number().int().min(0).max(23).default(8),
  /** Empty falls back to every ADMIN/EDITOR user. */
  review_digest_recipients: z.array(z.string().email()).default([]),
  review_digest_min_articles: z.number().int().positive().default(1),

  // Model selection (Spec §7.2)
  models: z
    .object({
      // Newer than the rest, so models saved without it still load. A cheap one
      // is enough: it follows the agency playbook, and a person picks the idea.
      ideas: z.string().min(1).default(IDEAS_MODEL),
      brief: z.string().min(1),
      draft: z.string().min(1),
      qa: z.string().min(1),
    })
    .default({
      ideas: IDEAS_MODEL,
      brief: '~anthropic/claude-sonnet-latest',
      draft: RECOMMENDED_MODELS.text[0].id,
      qa: '~anthropic/claude-sonnet-latest',
    }),

  textGeneration: z
    .object({
      provider: z.literal('openrouter'),
    })
    .default({ provider: 'openrouter' }),

  // Pictures, voice, music and video, all through OpenRouter.
  media_models: z
    .object({
      image: z.object({ model: z.string().min(1), quality: z.enum(['low', 'high']) }),
      voice: z.object({
        enabled: z.boolean(),
        model: z.string().min(1),
        /** 'default' is the model's first voice. */
        voice: z.string().min(1),
      }),
      music: z.object({ enabled: z.boolean(), model: z.string().min(1) }),
      video: z.object({
        /** Pictures brought to life per reel. 0 keeps them still. */
        clipsPerReel: z.number().int().min(0).max(3),
        model: z.string().min(1),
      }),
    })
    .default({
      image: { model: RECOMMENDED_MODELS.image[0].id, quality: 'high' },
      voice: { enabled: true, model: RECOMMENDED_MODELS.voice[0].id, voice: 'default' },
      music: { enabled: true, model: RECOMMENDED_MODELS.music[0].id },
      video: { clipsPerReel: 1, model: RECOMMENDED_MODELS.video[0].id },
    }),
  media_catalog: MediaCatalogSchema.default(DEFAULT_MEDIA_CATALOG),

  openrouter: z
    .object({
      modelCatalogSyncedAt: z.string().datetime().nullable().default(null),
      modelCatalog: z
        .array(
          z.object({
            id: z.string().min(1),
            name: z.string().min(1),
            description: z.string().nullable(),
            contextLength: z.number().int().positive().nullable(),
            inputModalities: z.array(z.string()),
            outputModalities: z.array(z.string()),
            promptPriceUsdPerToken: z.number().nonnegative().nullable(),
            completionPriceUsdPerToken: z.number().nonnegative().nullable(),
            cacheReadPriceUsdPerToken: z.number().nonnegative().nullable(),
            cacheWritePriceUsdPerToken: z.number().nonnegative().nullable(),
            supportsStructuredOutputs: z.boolean(),
            supportsTools: z.boolean(),
            createdAtUnix: z.number().int().nonnegative().nullable(),
          }),
        )
        .default([]),
    })
    .default({
      modelCatalogSyncedAt: null,
      modelCatalog: [],
    }),

  // Per-model pricing in USD per million tokens (Spec §7.4)
  pricing: z
    .record(
      z.string(),
      z.object({
        inputPerMTok: z.number().nonnegative(),
        outputPerMTok: z.number().nonnegative(),
        cacheWritePerMTok: z.number().nonnegative().optional(),
        cacheReadPerMTok: z.number().nonnegative().optional(),
      }),
    )
    .default({
      '~anthropic/claude-opus-latest': {
        inputPerMTok: 4,
        outputPerMTok: 20,
        cacheReadPerMTok: 0.2,
      },
      '~anthropic/claude-sonnet-latest': {
        inputPerMTok: 2,
        outputPerMTok: 10,
        cacheReadPerMTok: 0.1,
      },
      [IDEAS_MODEL]: {
        inputPerMTok: 0.1,
        outputPerMTok: 0.5,
      },
    }),
});

export type Settings = z.infer<typeof SettingsSchema>;
export type SettingKey = keyof Settings;
export type OpenRouterTextModel = Settings['openrouter']['modelCatalog'][number];

/** All settings with seeded defaults applied. */
export const DEFAULT_SETTINGS: Settings = SettingsSchema.parse({});

/** Read every setting for an organization, filling defaults for any unset/absent key. */
export async function getSettings(db: Db, organizationId: string): Promise<Settings> {
  const rows = await db.setting.findMany({ where: { organizationId } });
  const raw: Record<string, unknown> = {};
  for (const row of rows) {
    raw[row.key] = row.value;
  }
  return SettingsSchema.parse(raw);
}

export async function getSetting<K extends SettingKey>(
  db: Db,
  key: K,
  organizationId: string,
): Promise<Settings[K]> {
  const settings = await getSettings(db, organizationId);
  return settings[key];
}

/** Validate a single setting against its schema and upsert it for an organization. */
export async function setSetting<K extends SettingKey>(
  db: Db,
  key: K,
  value: unknown,
  organizationId: string,
): Promise<Settings[K]> {
  const parsed = SettingsSchema.shape[key].parse(value) as Settings[K];
  const jsonValue = parsed as unknown as Prisma.InputJsonValue;
  await db.setting.upsert({
    where: { organizationId_key: { organizationId, key } },
    create: { organizationId, key, value: jsonValue },
    update: { value: jsonValue },
  });
  return parsed;
}
