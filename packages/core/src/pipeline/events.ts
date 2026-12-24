import { z } from 'zod';
import { VoiceoverTrackSchema } from '../speech/voiceover-track';

/**
 * Pipeline event contracts.
 *
 * Zod only — this module must never import `inngest`, so `packages/core` stays
 * free of transport concerns (CLAUDE.md: no framework imports). The worker and
 * the dashboard build their Inngest clients from these schemas.
 *
 * IMPORTANT: Inngest's `EventSchemas` gives COMPILE-TIME types only; it does
 * not validate `event.data` at runtime. An event payload is external input
 * (Spec §10.1.5), so every handler must `.parse(event.data)` as its first step.
 *
 * Tenant fields (`organizationId`, `brandId`, `siteId`) are CLAIMS too. A
 * handler reads the tenant from the entity it processes (`resolveEventTenant`
 * in services/pipeline-service.ts) and refuses a payload that disagrees; it
 * never acts in the organisation a payload names. They stay in the payload for
 * concurrency keys and that cross-check.
 */
export const PIPELINE_EVENTS = {
  keywordClaimed: 'scribe/keyword.claimed',
  articleDrafted: 'scribe/article.drafted',
  regenerateRequested: 'scribe/article.regenerate.requested',
  discoveryRequested: 'scribe/discovery.requested',
  tickRequested: 'scribe/pipeline.tick.requested',
  /** Named exactly as Spec §10.1.1 names it. */
  articleApproved: 'article.approved',
  brandExtractRequested: 'scribe/brand.extract.requested',
  campaignRequested: 'scribe/campaign.requested',
  assetGenerateRequested: 'scribe/asset.generate.requested',
  assetRenderRequested: 'scribe/asset.render.requested',
  assetRendered: 'scribe/asset.rendered',
  /** Named per plan §8.9 — clean export re-verifies AssetReview + version in DB. */
  assetApproved: 'asset.approved',
} as const;

export const KeywordClaimedDataSchema = z.object({
  siteId: z.string().min(1),
  keywordId: z.string().min(1),
  term: z.string().min(1),
  source: z.string().nullable(),
  claimedAt: z.string().datetime(),
  /** Correlates every claim emitted by one tick run. */
  tickId: z.string().min(1),
  /** What the person who asked for this article typed for the writer. */
  instructions: z.string().max(4000).optional(),
});
export type KeywordClaimedData = z.infer<typeof KeywordClaimedDataSchema>;

export const EnrichmentOutcomeSchema = z.enum(['ok', 'skipped', 'failed']);

export const ArticleDraftedDataSchema = z.object({
  siteId: z.string().min(1),
  articleId: z.string().min(1),
  keywordId: z.string().min(1),
  title: z.string().nullable(),
  wordCount: z.number().int().nonnegative().nullable(),
  seoScore: z.number().nullable(),
  enrichment: z.object({
    heroImage: EnrichmentOutcomeSchema,
    inlineImages: z.object({
      ok: z.number().int().nonnegative(),
      failed: z.number().int().nonnegative(),
    }),
    taxonomy: EnrichmentOutcomeSchema,
  }),
});
export type ArticleDraftedData = z.infer<typeof ArticleDraftedDataSchema>;

/** A person asked for a rewrite. Who, and when, is in the audit log. */
export const RegenerateRequestedDataSchema = z.object({
  articleId: z.string().min(1),
  comments: z.string().max(4000).optional(),
});
export type RegenerateRequestedData = z.infer<typeof RegenerateRequestedDataSchema>;

export const DiscoveryRequestedDataSchema = z.object({
  siteId: z.string().min(1),
  reason: z.enum(['buffer_low', 'weekly_cron', 'manual']),
});
export type DiscoveryRequestedData = z.infer<typeof DiscoveryRequestedDataSchema>;

export const TickRequestedDataSchema = z.object({
  /** Omitted means every autopilot-enabled site. */
  siteId: z.string().min(1).optional(),
  /** Who asked for the manual run; null for the cron. Never an authorization. */
  actorId: z.string().min(1).nullable(),
});
export type TickRequestedData = z.infer<typeof TickRequestedDataSchema>;

/**
 * A human approved an article (Spec §10.1.1). Consumed by the publish worker.
 *
 * `actorId` is a CLAIM and is treated as untrusted: anyone who can reach the
 * event API can put any string there. `reviewId` is the load-bearing field —
 * it points at a Review row whose `reviewerId` is a foreign key to `User.id`,
 * written only behind an authenticated session. The publish step re-verifies
 * both against the database before touching the CMS.
 */
export const ArticleApprovedDataSchema = z.object({
  articleId: z.string().min(1),
  siteId: z.string().min(1),
  actorId: z.string().min(1),
  reviewId: z.string().min(1),
  /** Article.currentVersion at approval time; scopes the idempotency key. */
  version: z.number().int().nonnegative(),
  approvedAt: z.string().datetime(),
});
export type ArticleApprovedData = z.infer<typeof ArticleApprovedDataSchema>;

export const BrandExtractRequestedDataSchema = z.object({
  organizationId: z.string().min(1),
  brandId: z.string().min(1),
  url: z.string().url().optional(),
  actorId: z.string().min(1).nullable().optional(),
});
export type BrandExtractRequestedData = z.infer<typeof BrandExtractRequestedDataSchema>;

export const CampaignRequestedDataSchema = z.object({
  organizationId: z.string().min(1),
  brandId: z.string().min(1),
  campaignId: z.string().min(1),
  actorId: z.string().min(1).nullable().optional(),
});
export type CampaignRequestedData = z.infer<typeof CampaignRequestedDataSchema>;

export const AssetGenerateRequestedDataSchema = z.object({
  organizationId: z.string().min(1),
  brandId: z.string().min(1),
  assetId: z.string().min(1),
  campaignId: z.string().min(1).nullable().optional(),
  actorId: z.string().min(1).nullable().optional(),
  /** "generate" writes the content with AI first; "render" draws what is saved. */
  mode: z.enum(['generate', 'render']).default('generate'),
});
export type AssetGenerateRequestedData = z.infer<typeof AssetGenerateRequestedDataSchema>;

/**
 * Draw one exact version of an asset. The renderer loads the asset, its brand
 * kit and its pictures from the database and storage itself: frames with inline
 * images and fonts are far over the event size limit.
 */
export const AssetRenderRequestedDataSchema = z.object({
  organizationId: z.string().min(1),
  brandId: z.string().min(1),
  assetId: z.string().min(1),
  version: z.number().int().positive(),
  /** Reels only: one entry per scene. */
  voiceover: z.array(VoiceoverTrackSchema).optional(),
  /** Reels only: background track, and the scenes whose picture moves. */
  musicFileId: z.string().min(1).nullish(),
  clips: z
    .array(z.object({ sceneIndex: z.number().int().nonnegative(), mediaFileId: z.string().min(1) }))
    .optional(),
});
export type AssetRenderRequestedData = z.infer<typeof AssetRenderRequestedDataSchema>;

export const AssetRenderedDataSchema = z.object({
  organizationId: z.string().min(1),
  brandId: z.string().min(1),
  assetId: z.string().min(1),
  version: z.number().int().positive(),
  outputCount: z.number().int().nonnegative(),
  renderSeconds: z.number().nonnegative(),
  /** Facts about the files for QA; the files themselves are in storage. */
  files: z
    .array(
      z.object({
        role: z.enum(['slide', 'cover', 'pdf', 'final_video', 'preview']),
        bytes: z.number().int().nonnegative(),
        width: z.number().int().positive().optional(),
        height: z.number().int().positive().optional(),
        durationSeconds: z.number().positive().optional(),
        pages: z.number().int().positive().optional(),
        hasVoiceover: z.boolean().optional(),
      }),
    )
    .default([]),
});
export type AssetRenderedData = z.infer<typeof AssetRenderedDataSchema>;

export const AssetApprovedDataSchema = z.object({
  organizationId: z.string().min(1),
  brandId: z.string().min(1),
  assetId: z.string().min(1),
  actorId: z.string().min(1),
  reviewId: z.string().min(1),
  version: z.number().int().positive(),
  approvedAt: z.string().datetime(),
});
export type AssetApprovedData = z.infer<typeof AssetApprovedDataSchema>;
