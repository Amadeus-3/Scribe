import type { Db } from '../db/types';
import { getSettings, type Settings } from '../domain/settings';
import { logger } from '../observability/logger';
import { effectiveMonthlyBudgetUsd, platformConfig } from '../tenancy/platform';

/**
 * Cost/usage accounting for every LLM + image call (Spec §7.4, §10.7). The
 * UsageRecord table and the budget Settings (`monthly_budget_usd`,
 * `per_article_cost_ceiling_usd`) exist; this module is what actually records a
 * row per call and enforces the budget *before* each call.
 *
 * The budget guard is a SOFT pre-check: it blocks the next call once spend has
 * crossed a ceiling, so a single in-flight call can overshoot slightly. That is
 * acceptable per the spec intent ("checked before every call") and keeps the
 * guard cheap. It never gates publishing — only generation/image/discovery.
 */

/** Normalized token usage from any provider. */
export interface LlmUsage {
  inputTokens: number;
  outputTokens: number;
  /** Cached/prompt-cache-read input tokens, priced separately when known. */
  cachedTokens: number;
}

export const EMPTY_USAGE: LlmUsage = { inputTokens: 0, outputTokens: 0, cachedTokens: 0 };

/** Every billable call site, recorded on UsageRecord.purpose. */
export type UsagePurpose =
  | 'draft'
  | 'regenerate'
  | 'classify_taxonomy'
  | 'suggest_inline_images'
  | 'style_guide'
  | 'hero_image'
  | 'inline_image'
  | 'discovery_relevance'
  | 'discovery_web'
  | 'campaign_brief'
  | 'asset_spec'
  | 'asset_image'
  | 'tts_voiceover'
  | 'render_asset';

export type CostProvider = 'openrouter' | 'gemini' | 'elevenlabs' | 'openai_tts' | 'renderer';
export type UsageUnit = 'tokens' | 'image' | 'audio_seconds' | 'video_seconds' | 'render_seconds';

/** Raw OpenRouter `usage` object (all fields optional/defensive). */
interface OpenRouterUsageRaw {
  prompt_tokens?: number | null;
  completion_tokens?: number | null;
  prompt_tokens_details?: { cached_tokens?: number | null } | null;
}

/** Map OpenRouter usage → LlmUsage, splitting fresh vs cached input tokens. */
export function mapOpenRouterUsage(usage: OpenRouterUsageRaw | null | undefined): LlmUsage {
  if (!usage) return { ...EMPTY_USAGE };
  const prompt = Math.max(0, usage.prompt_tokens ?? 0);
  const cached = Math.max(0, usage.prompt_tokens_details?.cached_tokens ?? 0);
  return {
    inputTokens: Math.max(0, prompt - cached),
    outputTokens: Math.max(0, usage.completion_tokens ?? 0),
    cachedTokens: cached,
  };
}

/** Raw Gemini `usageMetadata` object. */
interface GeminiUsageRaw {
  promptTokenCount?: number | null;
  candidatesTokenCount?: number | null;
}

/** Map Gemini usageMetadata → LlmUsage (Gemini has no cache-read token tier here). */
export function mapGeminiUsage(meta: GeminiUsageRaw | null | undefined): LlmUsage {
  if (!meta) return { ...EMPTY_USAGE };
  return {
    inputTokens: Math.max(0, meta.promptTokenCount ?? 0),
    outputTokens: Math.max(0, meta.candidatesTokenCount ?? 0),
    cachedTokens: 0,
  };
}

const roundUsd = (n: number): number => Math.round(n * 1e6) / 1e6;

/**
 * Text cost in USD from token usage and the per-model pricing catalog (USD per
 * million tokens). Cached input is priced at cacheReadPerMTok when known, else
 * at the normal input rate. An unknown model degrades to $0 with a warning so a
 * missing price never blocks generation.
 */
export function computeTextCostUsd(
  pricing: Settings['pricing'],
  model: string,
  usage: LlmUsage,
): number {
  const entry = pricing[model];
  if (!entry) {
    logger.warn({ model }, 'no pricing entry for model — recording usage at $0 cost');
    return 0;
  }
  const cacheRate = entry.cacheReadPerMTok ?? entry.inputPerMTok;
  const cost =
    (usage.inputTokens * entry.inputPerMTok +
      usage.outputTokens * entry.outputPerMTok +
      usage.cachedTokens * cacheRate) /
    1_000_000;
  return roundUsd(cost);
}

/** Flat per-image cost in USD from the image pricing catalog. */
export function computeImageCostUsd(
  imagePricing: Settings['image_pricing'],
  model: string,
  imageCount: number,
): number {
  const entry = imagePricing[model];
  if (!entry) {
    logger.warn({ model }, 'no image pricing entry for model — recording usage at $0 cost');
    return 0;
  }
  return roundUsd(entry.perImageUsd * Math.max(0, imageCount));
}

/** Start of the current calendar month in UTC. */
export function monthStartUtc(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1, 0, 0, 0, 0));
}

export type BudgetScope = 'monthly' | 'article' | 'campaign' | 'asset' | 'platform';

const BUDGET_LABELS: Record<BudgetScope, string> = {
  monthly: 'Monthly AI budget',
  article: 'Per-article AI budget',
  campaign: 'Per-campaign AI budget',
  asset: 'Per-asset AI budget',
  platform: "Scribe's shared AI budget for this month",
};

/** Thrown by the budget guard before a call that would exceed a configured ceiling. */
export class BudgetExceededError extends Error {
  readonly scope: BudgetScope;
  readonly limitUsd: number;
  readonly spentUsd: number;
  constructor(
    scope: BudgetScope,
    limitUsd: number,
    spentUsd: number,
    /** What the reader can do about it; defaults to raising the setting. */
    hint = 'Raise the budget setting to continue.',
  ) {
    super(
      `${BUDGET_LABELS[scope]} reached: $${spentUsd.toFixed(2)} of $${limitUsd.toFixed(2)} spent. ${hint}`,
    );
    this.name = 'BudgetExceededError';
    this.scope = scope;
    this.limitUsd = limitUsd;
    this.spentUsd = spentUsd;
  }
}

/** Month-to-date spend across AI calls, in USD, optionally scoped by org/brand. */
export async function monthToDateSpendUsd(
  db: Db,
  now: Date = new Date(),
  scope: { organizationId?: string; brandId?: string } = {},
): Promise<number> {
  const agg = await db.usageRecord.aggregate({
    _sum: { costUsd: true },
    where: {
      createdAt: { gte: monthStartUtc(now) },
      ...(scope.organizationId ? { organizationId: scope.organizationId } : {}),
      ...(scope.brandId ? { brandId: scope.brandId } : {}),
    },
  });
  return Number(agg._sum.costUsd ?? 0);
}

/**
 * Spend recorded against a single article, in USD. Aggregates the UsageRecord
 * ledger (the source of truth, full precision) rather than the denormalized,
 * lower-precision Article.costUsd column, so both budget scopes agree.
 */
async function articleSpendUsd(db: Db, articleId: string): Promise<number> {
  const agg = await db.usageRecord.aggregate({
    _sum: { costUsd: true },
    where: { articleId },
  });
  return Number(agg._sum.costUsd ?? 0);
}

async function campaignSpendUsd(db: Db, campaignId: string): Promise<number> {
  const agg = await db.usageRecord.aggregate({
    _sum: { costUsd: true },
    where: { campaignId },
  });
  return Number(agg._sum.costUsd ?? 0);
}

async function assetSpendUsd(db: Db, assetId: string): Promise<number> {
  const agg = await db.usageRecord.aggregate({
    _sum: { costUsd: true },
    where: { assetId },
  });
  return Number(agg._sum.costUsd ?? 0);
}

/**
 * Budget guard — call BEFORE each AI/TTS request. Throws BudgetExceededError when
 * monthly, per-article, per-campaign, or per-asset spend has reached its ceiling,
 * or when all workspaces together have used up the platform's monthly budget.
 * A ceiling of 0 disables that scope (treated as "unlimited"), except that a
 * workspace other than the platform's is always held to the per-org cap.
 */
export async function assertWithinBudget(
  db: Db,
  args: {
    articleId?: string | null;
    campaignId?: string | null;
    assetId?: string | null;
    /** Whose budget this is. Required: the monthly limit and spend are per organisation. */
    organizationId: string;
    now?: Date;
  },
): Promise<void> {
  const settings = await getSettings(db, args.organizationId);
  const now = args.now ?? new Date();
  const platform = platformConfig();
  const isPlatform = args.organizationId === platform.platformOrganizationId;

  // Every workspace spends the operator's keys, so the total is checked first:
  // many small workspaces must never add up to more than the operator allows.
  if (platform.platformMonthlyBudgetUsd > 0) {
    const total = await monthToDateSpendUsd(db, now);
    if (total >= platform.platformMonthlyBudgetUsd) {
      throw new BudgetExceededError(
        'platform',
        platform.platformMonthlyBudgetUsd,
        total,
        isPlatform
          ? 'Raise PLATFORM_MONTHLY_BUDGET_USD on the server to continue.'
          : 'It resets on the 1st of next month.',
      );
    }
  }

  const monthlyLimit = effectiveMonthlyBudgetUsd(
    args.organizationId,
    settings.monthly_budget_usd,
    platform,
  );
  if (monthlyLimit > 0 || !isPlatform) {
    // The limit is the organisation's, so the spend is too: summing one brand
    // here would let an org exceed its budget brand by brand.
    const spent = await monthToDateSpendUsd(db, now, { organizationId: args.organizationId });
    if (spent >= monthlyLimit) {
      const capped = !isPlatform && monthlyLimit >= platform.orgMonthlyCapUsd;
      throw new BudgetExceededError(
        'monthly',
        monthlyLimit,
        spent,
        capped ? 'Your workspace allowance resets on the 1st of next month.' : undefined,
      );
    }
  }

  const articleLimit = settings.per_article_cost_ceiling_usd;
  if (args.articleId && articleLimit > 0) {
    const spent = await articleSpendUsd(db, args.articleId);
    if (spent >= articleLimit) {
      throw new BudgetExceededError('article', articleLimit, spent);
    }
  }

  const campaignLimit = settings.per_campaign_cost_ceiling_usd;
  if (args.campaignId && campaignLimit > 0) {
    const spent = await campaignSpendUsd(db, args.campaignId);
    if (spent >= campaignLimit) {
      throw new BudgetExceededError('campaign', campaignLimit, spent);
    }
  }

  const assetLimit = settings.per_asset_cost_ceiling_usd;
  if (args.assetId && assetLimit > 0) {
    const spent = await assetSpendUsd(db, args.assetId);
    if (spent >= assetLimit) {
      throw new BudgetExceededError('asset', assetLimit, spent);
    }
  }
}

/**
 * Record one UsageRecord row and increment article/campaign/asset denormalized
 * spend when scoped.
 */
export async function recordUsage(
  db: Db,
  args: {
    organizationId: string;
    brandId?: string | null;
    articleId?: string | null;
    campaignId?: string | null;
    assetId?: string | null;
    provider: CostProvider;
    model: string;
    purpose: UsagePurpose;
    unit?: UsageUnit;
    quantity?: number | null;
    usage: LlmUsage;
    costUsd: number;
  },
): Promise<void> {
  await db.usageRecord.create({
    data: {
      organizationId: args.organizationId,
      ...(args.brandId !== undefined ? { brandId: args.brandId } : {}),
      articleId: args.articleId ?? null,
      campaignId: args.campaignId ?? null,
      assetId: args.assetId ?? null,
      provider: args.provider,
      model: args.model,
      purpose: args.purpose,
      ...(args.unit !== undefined ? { unit: args.unit } : {}),
      ...(args.quantity !== undefined ? { quantity: args.quantity } : {}),
      inputTokens: args.usage.inputTokens,
      outputTokens: args.usage.outputTokens,
      cachedTokens: args.usage.cachedTokens,
      costUsd: args.costUsd,
    },
  });
  if (args.articleId) {
    await db.article.update({
      where: { id: args.articleId },
      data: { costUsd: { increment: args.costUsd } },
    });
  }
  if (args.campaignId) {
    await db.campaign.update({
      where: { id: args.campaignId },
      data: { costUsd: { increment: args.costUsd } },
    });
  }
  if (args.assetId) {
    await db.mediaAsset.update({
      where: { id: args.assetId },
      data: { costUsd: { increment: args.costUsd } },
    });
  }
}
