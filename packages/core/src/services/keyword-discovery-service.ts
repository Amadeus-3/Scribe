import type { Prisma, PrismaClient, SearchIntent } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import { getSettings } from '../domain/settings';
import {
  assertWithinBudget,
  computeTextCostUsd,
  recordUsage,
} from '../cost/usage';
import { logger } from '../observability/logger';
import {
  DEFAULT_DISCOVERY_LIMITS,
  DiscoveredKeywordSchema,
  type DiscoveredKeyword,
  type DiscoveryContext,
  type DiscoveryFetch,
  type DiscoveryResolveHost,
  type DiscoveryUsageSink,
  type KeywordSource,
} from '../keyword-sources/types';
import { resolveSiteTopics, buildNicheDescription } from '../keyword-sources/site-topics';
import { runDiscovery } from '../keyword-sources/run-discovery';
import { DEFAULT_KEYWORD_SOURCES } from '../keyword-sources/sources';
import { getGscServiceAccount, getOpenRouterApiKey } from './provider-credential-service';
import { assertSiteInScope, scopeFor, siteWhere } from '../tenancy/scope';

export interface EnqueueDiscoveredKeywordsInput {
  siteId: string;
  keywords: DiscoveredKeyword[];
}

export interface EnqueueDiscoveredKeywordsResult {
  created: number;
  skipped: number;
  bySource: Record<string, number>;
}

/**
 * Persist discovered candidates as QUEUED keywords with provenance + ranking
 * score. Validated per row, deduped vs existing site keywords (the unique
 * [siteId, term] constraint is the backstop), audited in-transaction. This is
 * the ONLY side effect of discovery — it never drafts or publishes. The site
 * must belong to the actor's organisation; any other behaves as missing.
 */
export async function enqueueDiscoveredKeywords(
  db: PrismaClient,
  actor: Actor,
  input: EnqueueDiscoveredKeywordsInput,
): Promise<EnqueueDiscoveredKeywordsResult> {
  authorize(actor, 'keyword.create');
  const tenant = await assertSiteInScope(db, input.siteId, scopeFor(actor));
  authorize(actor, 'keyword.create', {
    organizationId: tenant.organizationId,
    brandId: tenant.brandId,
  });

  // Defensive re-validation (discovery data originates from external sources).
  const valid = input.keywords.map((k) => DiscoveredKeywordSchema.parse(k));

  // Within-input dedupe (case-insensitive), keeping the highest score.
  const best = new Map<string, DiscoveredKeyword>();
  for (const candidate of valid) {
    const key = candidate.term.trim().toLowerCase();
    if (!key) continue;
    const prev = best.get(key);
    if (!prev || candidate.score > prev.score) best.set(key, candidate);
  }
  const deduped = [...best.values()];

  const existing = await db.keyword.findMany({
    where: { siteId: input.siteId },
    select: { term: true },
  });
  const existingTerms = new Set(existing.map((e) => e.term.toLowerCase()));
  const fresh = deduped.filter((k) => !existingTerms.has(k.term.toLowerCase()));
  const skipped = deduped.length - fresh.length;

  const bySource: Record<string, number> = {};
  for (const k of fresh) bySource[k.source] = (bySource[k.source] ?? 0) + 1;

  const { actorId, actorType } = auditActorFields(actor);
  const auditTenant = { organizationId: tenant.organizationId, brandId: tenant.brandId };

  if (fresh.length === 0) {
    await db.$transaction(async (tx) => {
      await recordAudit(tx, {
        actorId,
        actorType,
        action: 'keywords.discovered',
        entityType: 'Site',
        entityId: input.siteId,
        ...auditTenant,
        metadata: { created: 0, skipped, bySource: {} },
      });
    });
    return { created: 0, skipped, bySource: {} };
  }

  return db.$transaction(async (tx) => {
    const result = await tx.keyword.createMany({
      data: fresh.map((k) => ({
        siteId: input.siteId,
        term: k.term,
        intent: (k.intent ?? null) as SearchIntent | null,
        searchVolume: k.searchVolume ?? null,
        difficulty: k.difficulty ?? null,
        priority: Math.round(k.score * 100),
        status: 'QUEUED' as const,
        source: k.source,
        discoveryScore: k.score,
        sourceMetadata: k.metadata
          ? (k.metadata as unknown as Prisma.InputJsonValue)
          : undefined,
      })),
      skipDuplicates: true,
    });

    await recordAudit(tx, {
      actorId,
      actorType,
      action: 'keywords.discovered',
      entityType: 'Site',
      entityId: input.siteId,
      ...auditTenant,
      metadata: { created: result.count, skipped, bySource },
    });

    return { created: result.count, skipped, bySource };
  });
}

export interface RunSiteDiscoveryOptions {
  fetchFn?: DiscoveryFetch;
  resolveHost?: DiscoveryResolveHost;
  /** Override the default source list (e.g. to run a single source). */
  sources?: KeywordSource[];
}

export interface RunSiteDiscoveryResult extends EnqueueDiscoveredKeywordsResult {
  candidates: number;
  errors: Array<{ source: string; message: string }>;
}

/**
 * One organisation's sites that opted into the weekly discovery cron. The cron
 * still checks the organisation's own `discovery_cron_enabled` first.
 */
export async function listDiscoverySites(
  db: PrismaClient,
  organizationId: string,
): Promise<string[]> {
  const sites = await db.site.findMany({
    where: { ...siteWhere({ organizationId }), status: 'ACTIVE', discoveryEnabled: true },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  return sites.map((site) => site.id);
}

/** Organisations with at least one site opted into weekly discovery (the cron's loop). */
export async function listDiscoveryOrganizations(db: PrismaClient): Promise<string[]> {
  const organizations = await db.organization.findMany({
    where: { brands: { some: { sites: { some: { status: 'ACTIVE', discoveryEnabled: true } } } } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  return organizations.map((org) => org.id);
}

/**
 * End-to-end discovery for one site: build the context (resolve topics, decrypt
 * GSC creds, get the OpenRouter key + models), run the enabled sources, and
 * enqueue the results. Used by the manual "Discover topics" action and the
 * opt-in weekly cron (which passes `systemActorFor(site's organisation)`).
 *
 * Everything is the actor's organisation's: the site must be one of its sites,
 * and the settings, API keys and budget are its own.
 */
export async function runSiteDiscovery(
  db: PrismaClient,
  actor: Actor,
  siteId: string,
  options: RunSiteDiscoveryOptions = {},
): Promise<RunSiteDiscoveryResult> {
  authorize(actor, 'keyword.create');
  const tenant = await assertSiteInScope(db, siteId, scopeFor(actor));
  authorize(actor, 'keyword.create', {
    organizationId: tenant.organizationId,
    brandId: tenant.brandId,
  });
  const site = await db.site.findUnique({ where: { id: siteId }, include: { styleGuide: true } });
  if (!site) {
    throw new Error('Site not found.');
  }

  const topics = resolveSiteTopics(site.styleGuide);
  const nicheDescription = buildNicheDescription(topics, site.styleGuide);
  const settings = await getSettings(db, tenant.organizationId);

  // Budget guard — discovery uses paid LLM calls (relevance + web search).
  await assertWithinBudget(db, { organizationId: tenant.organizationId });

  const [serviceAccount, openRouterKey] = await Promise.all([
    getGscServiceAccount(db, actor, 'keyword.create').catch(() => undefined),
    getOpenRouterApiKey(db, actor).catch(() => undefined),
  ]);

  const fetchFn: DiscoveryFetch =
    options.fetchFn ?? (fetch as unknown as DiscoveryFetch);

  // Collect per-call usage during discovery, then record it after the run.
  const usageEntries: Array<Parameters<DiscoveryUsageSink>[0]> = [];
  const onUsage: DiscoveryUsageSink = (entry) => usageEntries.push(entry);

  const ctx: DiscoveryContext = {
    site: {
      id: site.id,
      name: site.name,
      baseUrl: site.baseUrl,
      gscPropertyUrl: site.gscPropertyUrl,
    },
    topics,
    nicheDescription,
    now: new Date(),
    fetchFn,
    resolveHost: options.resolveHost,
    logger,
    gsc: serviceAccount ? { serviceAccount } : undefined,
    llm: openRouterKey
      ? {
          apiKey: openRouterKey,
          relevanceModel: settings.models.qa,
          webModel: settings.models.draft,
          onUsage,
        }
      : undefined,
    limits: DEFAULT_DISCOVERY_LIMITS,
  };

  const discovery = await runDiscovery(ctx, options.sources ?? DEFAULT_KEYWORD_SOURCES, {
    maxTotal: settings.keyword_buffer_target,
  });

  // Record discovery LLM spend (best-effort — never blocks enqueueing).
  for (const entry of usageEntries) {
    try {
      await recordUsage(db, {
        organizationId: tenant.organizationId,
        brandId: tenant.brandId,
        provider: 'openrouter',
        model: entry.model,
        purpose: entry.purpose,
        usage: entry.usage,
        costUsd: computeTextCostUsd(settings.pricing, entry.model, entry.usage),
      });
    } catch (e) {
      logger.warn(
        { errorMessage: e instanceof Error ? e.message : 'unknown' },
        'failed to record discovery usage',
      );
    }
  }

  const enqueue = await enqueueDiscoveredKeywords(db, actor, {
    siteId,
    keywords: discovery.keywords,
  });

  return { ...enqueue, candidates: discovery.keywords.length, errors: discovery.errors };
}
