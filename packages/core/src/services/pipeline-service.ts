import { Prisma, type PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { OpenRouterChatError, type AiFailure } from '../ai/openrouter-chat';
import { recordAudit } from '../audit/audit-log';
import { auditActorFields } from '../auth/system-actor';
import { BudgetExceededError, monthToDateSpendUsd } from '../cost/usage';
import { getSettings } from '../domain/settings';
import { UserFacingError } from '../domain/user-facing-error';
import { parseSeoReport } from '../seo/seo-report';
import { decidePacing, rollingWindowStart, type PacingDecision } from '../pipeline/pacing';
import type { Db } from '../db/types';
import type { DigestArticle } from '../notify/review-digest';
import { authorize, type Actor } from '../auth/authorize';
import {
  CrossTenantAccessError,
  assertKeywordInScope,
  assertSiteInScope,
  scopeFor,
  siteWhere,
} from '../tenancy/scope';
import { hasOpenRouterApiKey } from './provider-credential-service';

/**
 * Database side of the autopilot and the other background jobs: which sites
 * are eligible, how much they have produced, the atomic keyword claim, and
 * which organisation an event's entity belongs to.
 *
 * Every function that reads or changes tenant data takes the organisation it
 * works for and filters by it. Background work has no session to take the
 * organisation from, so crons loop over organisations and event handlers read
 * it from the entity they process (`resolveEventTenant`).
 *
 * The pacing DECISION is pure and lives in pipeline/pacing.ts; this module only
 * supplies its inputs and executes its outcome.
 */

export interface AutopilotSite {
  id: string;
  name: string;
  /** Per-site override; null inherits the organisation's setting. */
  articlesPerWeek: number | null;
}

/**
 * Sites the autopilot may draft for.
 *
 * The style-guide requirement lives HERE rather than in the draft function on
 * purpose. `generateArticleDraft` hard-throws without a style guide, so a site
 * missing one would have its keyword claimed, fail, release, and be re-claimed
 * by the next tick — forever, 96 times a day. Never claim what you cannot
 * draft. The dashboard surfaces the missing style guide so the silence is
 * explained rather than mysterious.
 */
const AUTOPILOT_SITE_WHERE = {
  status: 'ACTIVE',
  autopilotEnabled: true,
  styleGuide: { isNot: null },
} satisfies Prisma.SiteWhereInput;

/** One organisation's sites the autopilot may draft for. */
export async function listAutopilotSites(
  db: PrismaClient,
  organizationId: string,
): Promise<AutopilotSite[]> {
  const sites = await db.site.findMany({
    where: { ...siteWhere({ organizationId }), ...AUTOPILOT_SITE_WHERE },
    select: { id: true, name: true, autopilotArticlesPerWeek: true },
    orderBy: { createdAt: 'asc' },
  });
  return sites.map((site) => ({
    id: site.id,
    name: site.name,
    articlesPerWeek: site.autopilotArticlesPerWeek,
  }));
}

/** One organisation's autopilot-enabled sites blocked purely by a missing style guide. */
export async function listAutopilotSitesBlockedOnStyleGuide(
  db: PrismaClient,
  organizationId: string,
): Promise<Array<{ id: string; name: string }>> {
  return db.site.findMany({
    where: {
      ...siteWhere({ organizationId }),
      status: 'ACTIVE',
      autopilotEnabled: true,
      styleGuide: { is: null },
    },
    select: { id: true, name: true },
  });
}

/**
 * Organisations the autopilot tick should evaluate.
 *
 * The cron evaluates every organisation that has an eligible site. A manual
 * request ("Run autopilot now") is narrowed to the organisation of the site it
 * names, else of the user who asked. Both are read from the database and only
 * ever NARROW the run: the payload's `actorId` is an unverified claim, so the
 * most a forged request can do is run one organisation's normal, paced tick
 * early. A request whose site and user belong to different organisations is
 * refused outright, because nothing legitimate sends one.
 */
export async function listAutopilotOrganizations(
  db: PrismaClient,
  request: { siteId?: string; actorId?: string | null } | null = null,
): Promise<string[]> {
  let organizationId: string | undefined;
  if (request?.siteId) {
    const tenant = await resolveEventTenant(db, { kind: 'site', id: request.siteId });
    if (!tenant) return [];
    organizationId = tenant.organizationId;
  }
  if (request?.actorId) {
    const user = await db.user.findUnique({
      where: { id: request.actorId },
      select: { organizationId: true },
    });
    if (!user) return [];
    if (organizationId && user.organizationId !== organizationId) {
      throw new EventTenantMismatchError('site', request.siteId ?? '');
    }
    organizationId = user.organizationId;
  }

  const organizations = await db.organization.findMany({
    where: {
      ...(organizationId ? { id: organizationId } : {}),
      brands: { some: { sites: { some: AUTOPILOT_SITE_WHERE } } },
    },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  return organizations.map((org) => org.id);
}

export interface SiteThroughput {
  siteId: string;
  articlesInWindow: number;
  lastArticleAt: Date | null;
  unreviewed: number;
  /** Ready to be written now. An article planned for a later day is not. */
  queuedKeywords: number;
  inProgress: number;
}

/** Midnight UTC of the current day, the way calendar days are stored. */
function today(): Date {
  return new Date(new Date().toISOString().slice(0, 10));
}

/**
 * Load pacing inputs for many sites of one organisation in a fixed number of
 * queries.
 *
 * Grouped queries rather than four per site: the tick runs every 15 minutes
 * and is mostly a no-op, so it must stay cheap when idle. Site ids outside the
 * organisation are dropped rather than reported as zeroes, so a caller can
 * never pace (and then claim for) another organisation's site.
 *
 * `lastArticleAt` is deliberately a SEPARATE, unwindowed query — the newest
 * article can predate the rolling window, and spacing must still measure from
 * it.
 */
export async function loadSiteThroughput(
  db: PrismaClient,
  organizationId: string,
  siteIds: string[],
  windowStart: Date,
): Promise<Map<string, SiteThroughput>> {
  const result = new Map<string, SiteThroughput>();
  if (siteIds.length === 0) return result;

  const owned = await db.site.findMany({
    where: { ...siteWhere({ organizationId }), id: { in: siteIds } },
    select: { id: true },
  });
  const ownedIds = owned.map((site) => site.id);
  if (ownedIds.length === 0) return result;

  for (const siteId of ownedIds) {
    result.set(siteId, {
      siteId,
      articlesInWindow: 0,
      lastArticleAt: null,
      unreviewed: 0,
      queuedKeywords: 0,
      inProgress: 0,
    });
  }

  const [inWindow, newest, unreviewed, queued, inProgress] = await Promise.all([
    db.article.groupBy({
      by: ['siteId'],
      where: { siteId: { in: ownedIds }, createdAt: { gte: windowStart } },
      _count: { _all: true },
    }),
    db.article.groupBy({
      by: ['siteId'],
      where: { siteId: { in: ownedIds } },
      _max: { createdAt: true },
    }),
    // Both statuses are unreviewed human work. Capping only PENDING_REVIEW
    // would let an ignored changes-requested pile grow without ever throttling.
    db.article.groupBy({
      by: ['siteId'],
      where: { siteId: { in: ownedIds }, status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] } },
      _count: { _all: true },
    }),
    db.keyword.groupBy({
      by: ['siteId'],
      where: {
        siteId: { in: ownedIds },
        status: 'QUEUED',
        article: { is: null },
        OR: [{ scheduledOn: null }, { scheduledOn: { lte: today() } }],
      },
      _count: { _all: true },
    }),
    db.keyword.groupBy({
      by: ['siteId'],
      where: { siteId: { in: ownedIds }, status: 'IN_PROGRESS' },
      _count: { _all: true },
    }),
  ]);

  for (const row of inWindow) {
    const entry = result.get(row.siteId);
    if (entry) entry.articlesInWindow = row._count._all;
  }
  for (const row of newest) {
    const entry = result.get(row.siteId);
    if (entry) entry.lastArticleAt = row._max.createdAt;
  }
  for (const row of unreviewed) {
    const entry = result.get(row.siteId);
    if (entry) entry.unreviewed = row._count._all;
  }
  for (const row of queued) {
    const entry = result.get(row.siteId);
    if (entry) entry.queuedKeywords = row._count._all;
  }
  for (const row of inProgress) {
    const entry = result.get(row.siteId);
    if (entry) entry.inProgress = row._count._all;
  }

  return result;
}

export interface AutopilotSitePlan {
  siteId: string;
  name: string;
  slots: PacingDecision['slots'];
  reason: PacingDecision['reason'];
  /** The site's keyword buffer is below the low-water mark: ask discovery to top it up. */
  requestDiscovery: boolean;
}

/** What one tick should do for one organisation. JSON-safe, so it can be a step result. */
export interface AutopilotOrganizationPlan {
  organizationId: string;
  /** Why nothing runs for this organisation on this tick, or null when its sites were paced. */
  skipped:
    | 'autopilot_enabled is false'
    | 'no_api_key'
    | 'waiting_after_failure'
    | 'budget_reserve_reached'
    | 'no eligible sites'
    | null;
  /** With `waiting_after_failure`: what went wrong, in words for a person. */
  reason?: string;
  reclaimed: number;
  budget: { spent: number; stopAt: number } | null;
  sites: AutopilotSitePlan[];
}

/**
 * Plan one organisation's share of an autopilot tick: its settings, its stale
 * claims, its budget, its sites. Nothing here claims or drafts; the worker acts
 * on the plan.
 *
 * Everything is the organisation's own, which is what keeps one tenant from
 * affecting another: an organisation over its budget pauses only itself.
 */
export async function planAutopilotTick(
  db: PrismaClient,
  organizationId: string,
  options: { now?: Date; siteId?: string } = {},
): Promise<AutopilotOrganizationPlan> {
  const now = options.now ?? new Date();
  const settings = await getSettings(db, organizationId);
  const plan: AutopilotOrganizationPlan = {
    organizationId,
    skipped: null,
    reclaimed: 0,
    budget: null,
    sites: [],
  };
  if (!settings.autopilot_enabled) {
    return { ...plan, skipped: 'autopilot_enabled is false' };
  }

  // Return claims orphaned by a crashed worker before deciding anything, or
  // their keywords would be invisible to the queue count below.
  plan.reclaimed = await reclaimStaleKeywords(db, settings.autopilot_stale_claim_minutes, now, {
    organizationId,
  });

  // Never claim what cannot be drafted: every claim would fail the same way and
  // the whole queue would be used up within hours.
  if (!(await hasOpenRouterApiKey(db, organizationId))) {
    return { ...plan, skipped: 'no_api_key' };
  }
  const pause = await getAutopilotPause(db, organizationId, now);
  if (pause) {
    return { ...plan, skipped: 'waiting_after_failure', reason: pause.reason };
  }

  // Stop BEFORE claiming rather than after paying. assertWithinBudget is a
  // soft pre-check, so without a reserve the autopilot would consume the last
  // dollar and leave the human no headroom to fix or regenerate a draft.
  if (settings.monthly_budget_usd > 0) {
    const spent = await monthToDateSpendUsd(db, now, { organizationId });
    const stopAt = settings.monthly_budget_usd * (1 - settings.autopilot_budget_reserve_pct / 100);
    plan.budget = { spent, stopAt };
    if (spent >= stopAt) {
      return { ...plan, skipped: 'budget_reserve_reached' };
    }
  }

  const all = await listAutopilotSites(db, organizationId);
  const sites = options.siteId ? all.filter((site) => site.id === options.siteId) : all;
  if (sites.length === 0) {
    return { ...plan, skipped: 'no eligible sites' };
  }

  const throughput = await loadSiteThroughput(
    db,
    organizationId,
    sites.map((site) => site.id),
    rollingWindowStart(now),
  );

  for (const site of sites) {
    const stats = throughput.get(site.id);
    if (!stats) continue;
    const decision = decidePacing(
      {
        articlesPerWeek: site.articlesPerWeek ?? settings.autopilot_articles_per_week,
        maxUnreviewed: settings.autopilot_max_unreviewed,
        minSpacingMinutes: settings.autopilot_min_spacing_minutes,
        runWindow: settings.autopilot_run_window,
      },
      {
        now,
        articlesInWindow: stats.articlesInWindow,
        lastArticleAt: stats.lastArticleAt,
        unreviewed: stats.unreviewed,
        queuedKeywords: stats.queuedKeywords,
        inProgress: stats.inProgress,
      },
    );
    plan.sites.push({
      siteId: site.id,
      name: site.name,
      slots: decision.slots,
      reason: decision.reason,
      requestDiscovery: stats.queuedKeywords < settings.autopilot_keyword_buffer_low_water,
    });
  }
  return plan;
}

export interface ClaimedKeyword {
  id: string;
  term: string;
  siteId: string;
  source: string | null;
}

/**
 * Atomically move ONE eligible QUEUED keyword of one site to IN_PROGRESS and
 * return it.
 *
 * This is the only thing that truly prevents the same keyword being drafted
 * twice; everything else (Inngest idempotency, the Article.keywordId unique
 * constraint) is a backstop layered on top.
 *
 * Raw SQL is justified here because database-level atomicity IS the behaviour:
 * `FOR UPDATE SKIP LOCKED` makes concurrent ticks select DIFFERENT rows instead
 * of racing for the same one, and Prisma's `updateMany` cannot express
 * RETURNING over a locked subselect. The NOT EXISTS guard means a keyword that
 * somehow already produced an article is never handed out again. The EXISTS
 * guard means a site id from another organisation claims nothing. An article
 * planned for a later day on the calendar waits for that day.
 */
export async function claimNextKeyword(
  db: PrismaClient,
  siteId: string,
  organizationId: string,
): Promise<ClaimedKeyword | null> {
  const rows = await db.$queryRaw<ClaimedKeyword[]>(Prisma.sql`
    UPDATE "Keyword" k
       SET status = 'IN_PROGRESS'::"KeywordStatus",
           "claimedAt" = NOW()
     WHERE k.id = (
       SELECT c.id
         FROM "Keyword" c
        WHERE c."siteId" = ${siteId}
          AND c.status = 'QUEUED'::"KeywordStatus"
          AND (c."scheduledOn" IS NULL OR c."scheduledOn" <= ${today()}::date)
          AND EXISTS (
            SELECT 1
              FROM "Site" s
              JOIN "Brand" b ON b.id = s."brandId"
             WHERE s.id = c."siteId"
               AND b."organizationId" = ${organizationId}
          )
          AND NOT EXISTS (SELECT 1 FROM "Article" a WHERE a."keywordId" = c.id)
        ORDER BY c.priority DESC,
                 c."discoveryScore" DESC NULLS LAST,
                 c."sourcedAt" ASC
        LIMIT 1
        FOR UPDATE SKIP LOCKED
     )
    RETURNING k.id, k.term, k."siteId", k.source
  `);
  return rows[0] ?? null;
}

/**
 * Claim one specific keyword because a person asked for that article now.
 *
 * Compare-and-set like the autopilot's claim, so a click and a tick can never
 * both start the same article. SKIPPED is allowed: asking again is the retry.
 * The organisation filter makes a keyword id from another tenant claim nothing.
 */
export async function claimKeyword(
  db: Db,
  keywordId: string,
  organizationId: string,
): Promise<ClaimedKeyword | null> {
  const claimed = await db.keyword.updateMany({
    where: {
      id: keywordId,
      site: siteWhere({ organizationId }),
      status: { in: ['QUEUED', 'SKIPPED'] },
      article: { is: null },
    },
    data: { status: 'IN_PROGRESS', claimedAt: new Date() },
  });
  if (claimed.count !== 1) return null;
  return db.keyword.findUnique({
    where: { id: keywordId },
    select: { id: true, term: true, siteId: true, source: true },
  });
}

/**
 * Release a claim on one organisation's keyword.
 *
 * The `status: 'IN_PROGRESS'` predicate is load-bearing, not defensive noise.
 * On a successful draft `createDraftRecords` has already set the keyword to
 * DONE; without this compare-and-set a late failure handler would flip a DONE
 * keyword back to QUEUED and the article would be drafted a second time.
 *
 * Returns true when a claim was actually released.
 */
export async function releaseKeyword(
  db: Db,
  keywordId: string,
  to: 'QUEUED' | 'SKIPPED',
  organizationId: string,
): Promise<boolean> {
  const result = await db.keyword.updateMany({
    where: { id: keywordId, site: siteWhere({ organizationId }), status: 'IN_PROGRESS' },
    data: { status: to, claimedAt: null },
  });
  return result.count === 1;
}

/**
 * Confirm a claim when the writing really starts.
 *
 * Runs wait in line, so a claim can look stale and go back to the queue before
 * its run begins. Renewing it here, or taking it back, keeps the keyword from
 * being handed out again halfway through. False when there is nothing left to
 * write: the article exists, or a person skipped or removed the keyword.
 */
export async function holdKeywordClaim(
  db: Db,
  keywordId: string,
  organizationId: string,
): Promise<boolean> {
  const held = await db.keyword.updateMany({
    where: {
      id: keywordId,
      site: siteWhere({ organizationId }),
      status: { in: ['IN_PROGRESS', 'QUEUED'] },
      article: { is: null },
    },
    data: { status: 'IN_PROGRESS', claimedAt: new Date() },
  });
  return held.count === 1;
}

/** Two hours: what a writer working through MCP is promised, and far beyond any run. */
export const ABANDONED_CLAIM_MINUTES = 120;

/** One draft takes minutes, so after this a person may put the keyword back. */
export const STUCK_CLAIM_MINUTES = 30;

/**
 * Return claims orphaned by a crashed worker to the queue.
 *
 * With `scope`, only that organisation's claims (the tick, which uses the
 * organisation's own stale threshold). Without it this is PLATFORM-WIDE
 * maintenance: it touches every tenant's keywords, but only ever moves a stale
 * IN_PROGRESS claim back to QUEUED and clears its timestamp, which is exactly
 * what that tenant's own tick would do.
 *
 * Keyword has no `updatedAt`, which is why `claimedAt` exists: without a
 * timestamp set at claim time, an interrupted run would leave a keyword in
 * IN_PROGRESS with no way to tell how long it had been there.
 */
export async function reclaimStaleKeywords(
  db: PrismaClient,
  staleAfterMinutes: number,
  now: Date = new Date(),
  scope?: { organizationId: string },
): Promise<number> {
  const cutoff = new Date(now.getTime() - staleAfterMinutes * 60_000);
  const result = await db.keyword.updateMany({
    where: {
      status: 'IN_PROGRESS',
      claimedAt: { lt: cutoff },
      ...(scope ? { site: siteWhere(scope) } : {}),
    },
    data: { status: 'QUEUED', claimedAt: null },
  });
  return result.count;
}

/**
 * Put a keyword that was skipped, or that got stuck while being written, back
 * in the queue (dashboard "Requeue" action). Only a keyword of the actor's
 * organisation; any other id behaves as missing.
 */
export async function requeueKeyword(
  db: PrismaClient,
  actor: Actor,
  keywordId: string,
): Promise<boolean> {
  let tenant: { brandId: string; organizationId: string };
  try {
    tenant = await assertKeywordInScope(db, keywordId, scopeFor(actor));
  } catch (e) {
    if (e instanceof CrossTenantAccessError) return false;
    throw e;
  }
  return db.$transaction(async (tx) => {
    const result = await tx.keyword.updateMany({
      where: {
        id: keywordId,
        site: siteWhere(scopeFor(actor)),
        article: { is: null },
        OR: [
          { status: 'SKIPPED' },
          {
            status: 'IN_PROGRESS',
            claimedAt: { lt: new Date(Date.now() - STUCK_CLAIM_MINUTES * 60_000) },
          },
        ],
      },
      data: { status: 'QUEUED', claimedAt: null },
    });
    if (result.count !== 1) return false;
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'keyword.requeued',
      entityType: 'Keyword',
      entityId: keywordId,
      organizationId: tenant.organizationId,
      brandId: tenant.brandId,
    });
    return true;
  });
}

const AWAITING_DIGEST_WHERE = {
  status: 'PENDING_REVIEW',
  reviewNotifiedAt: null,
} satisfies Prisma.ArticleWhereInput;

/** Organisations with review work nobody has been told about yet (the digest's loop). */
export async function listOrganizationsAwaitingReview(db: PrismaClient): Promise<string[]> {
  const organizations = await db.organization.findMany({
    where: { brands: { some: { sites: { some: { articles: { some: AWAITING_DIGEST_WHERE } } } } } },
    select: { id: true },
    orderBy: { createdAt: 'asc' },
  });
  return organizations.map((org) => org.id);
}

/** One organisation's articles awaiting review that nobody has been told about yet. */
export async function listUnnotifiedForReview(
  db: PrismaClient,
  organizationId: string,
): Promise<DigestArticle[]> {
  const articles = await db.article.findMany({
    where: { ...AWAITING_DIGEST_WHERE, site: siteWhere({ organizationId }) },
    include: { site: { select: { name: true } } },
    orderBy: { createdAt: 'asc' },
    take: 50,
  });
  return articles.map((article) => ({
    id: article.id,
    title: article.title,
    siteName: article.site.name,
    autoGenerated: article.autoGenerated,
    seoScore: parseSeoReport(article.qaReport)?.score ?? null,
    createdAt: article.createdAt,
  }));
}

/** Mark one organisation's digest articles as notified, AFTER a successful send. */
export async function markReviewNotified(
  db: PrismaClient,
  organizationId: string,
  articleIds: string[],
): Promise<number> {
  if (articleIds.length === 0) return 0;
  const result = await db.article.updateMany({
    where: { id: { in: articleIds }, site: siteWhere({ organizationId }) },
    data: { reviewNotifiedAt: new Date() },
  });
  return result.count;
}

/**
 * Digest recipients for one organisation: its configured list, else its own
 * active ADMIN/EDITOR users. Never anyone from another organisation, since the
 * digest names that organisation's articles.
 */
export async function resolveDigestRecipients(
  db: PrismaClient,
  organizationId: string,
  configured: string[],
): Promise<string[]> {
  if (configured.length > 0) return configured;
  const users = await db.user.findMany({
    where: { organizationId, role: { in: ['ADMIN', 'EDITOR'] }, status: 'ACTIVE' },
    select: { email: true },
    orderBy: { createdAt: 'asc' },
  });
  return users.map((user) => user.email).filter((email): email is string => Boolean(email));
}

/**
 * Audit that the autopilot gave up on a keyword, so the silence is explained.
 * The row lands in the keyword's organisation, which must be the actor's.
 */
export async function recordKeywordSkipped(
  db: Db,
  actor: Actor,
  keywordId: string,
  error: string,
): Promise<void> {
  const tenant = await assertKeywordInScope(db, keywordId, scopeFor(actor));
  await recordAudit(db, {
    ...auditActorFields(actor),
    action: 'keyword.autopilotFailed',
    entityType: 'Keyword',
    entityId: keywordId,
    organizationId: tenant.organizationId,
    brandId: tenant.brandId,
    metadata: { error: error.slice(0, 240) },
  });
}

const SkipMetadataSchema = z.object({ error: z.string() });

/**
 * Why each skipped keyword of a site was given up on. Keyword has no error
 * column; the drafter writes the reason in the audit log.
 */
export async function listKeywordSkipReasons(
  db: PrismaClient,
  actor: Actor,
  siteId: string,
): Promise<Map<string, string>> {
  const s = scopeFor(actor);
  authorize(actor, 'keyword.read', s);
  await assertSiteInScope(db, siteId, s);
  const skipped = await db.keyword.findMany({
    where: { siteId, status: 'SKIPPED' },
    select: { id: true },
  });
  const reasons = new Map<string, string>();
  if (skipped.length === 0) return reasons;
  const rows = await db.auditLog.findMany({
    where: {
      entityType: 'Keyword',
      entityId: { in: skipped.map((keyword) => keyword.id) },
      action: 'keyword.autopilotFailed',
    },
    orderBy: { createdAt: 'asc' },
    select: { entityId: true, metadata: true },
  });
  // Oldest first, so the latest reason is the one that stays.
  for (const row of rows) {
    const parsed = SkipMetadataSchema.safeParse(row.metadata);
    if (parsed.success) reasons.set(row.entityId, parsed.data.error);
  }
  return reasons;
}

const AUTOPILOT_PAUSE_KEY = 'autopilot_pause';

/** Stored as a Setting row: the key, the credit and the model are the organisation's. */
const AutopilotPauseSchema = z.object({
  reason: z.string().min(1),
  /** The writing model at the time. Picking another one may be the fix. */
  model: z.string(),
  pausedAt: z.string().datetime(),
  until: z.string().datetime(),
});
export type AutopilotPause = z.infer<typeof AutopilotPauseSchema>;

/**
 * Why autopilot is waiting, or null when it may work.
 *
 * It ends by itself when the key or the model changes, and at `until`: adding
 * credit happens at OpenRouter, so trying again is the only way to notice it.
 */
export async function getAutopilotPause(
  db: PrismaClient,
  organizationId: string,
  now: Date = new Date(),
): Promise<AutopilotPause | null> {
  const row = await db.setting.findUnique({
    where: { organizationId_key: { organizationId, key: AUTOPILOT_PAUSE_KEY } },
  });
  const parsed = AutopilotPauseSchema.safeParse(row?.value);
  if (!parsed.success) return null;
  const pause = parsed.data;
  if (now >= new Date(pause.until)) return null;

  const [settings, newerKey] = await Promise.all([
    getSettings(db, organizationId),
    db.providerCredential.count({
      where: {
        organizationId,
        provider: 'openrouter',
        updatedAt: { gt: new Date(pause.pausedAt) },
      },
    }),
  ]);
  return newerKey > 0 || settings.models.draft !== pause.model ? null : pause;
}

/** End the wait: a person asked for it, or an article got written after all. */
export async function resumeAutopilot(db: PrismaClient, actor: Actor): Promise<void> {
  const { organizationId } = actor;
  authorize(actor, 'article.create', { organizationId });
  await db.$transaction(async (tx) => {
    const removed = await tx.setting.deleteMany({
      where: { organizationId, key: AUTOPILOT_PAUSE_KEY },
    });
    if (removed.count === 0) return;
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'autopilot.resumed',
      entityType: 'Setting',
      entityId: AUTOPILOT_PAUSE_KEY,
      organizationId,
    });
  });
}

interface DraftFailureRule {
  /** Extra attempts before giving up. Each one can cost a full article. */
  retries: 0 | 1 | 2;
  /** SKIPPED needs a person; QUEUED means the keyword was never the problem. */
  to: 'QUEUED' | 'SKIPPED';
  /** How long autopilot leaves the rest of the queue alone. */
  pauseHours: number;
}

const DRAFT_FAILURE_RULES: Record<AiFailure, DraftFailureRule> = {
  setup: { retries: 0, to: 'QUEUED', pauseHours: 24 },
  temporary: { retries: 2, to: 'QUEUED', pauseHours: 1 },
  // From here on the keyword is skipped, so a model that cannot do the job
  // never works through the queue at full price: hence the pause as well.
  rejected: { retries: 1, to: 'SKIPPED', pauseHours: 6 },
  truncated: { retries: 0, to: 'SKIPPED', pauseHours: 6 },
  timeout: { retries: 0, to: 'SKIPPED', pauseHours: 6 },
  request: { retries: 0, to: 'SKIPPED', pauseHours: 6 },
  refused: { retries: 0, to: 'SKIPPED', pauseHours: 0 },
};
/** Something about this keyword or site that a person has to change. */
const EXPLAINED_FAILURE: DraftFailureRule = { retries: 0, to: 'SKIPPED', pauseHours: 0 };
const UNEXPECTED_FAILURE: DraftFailureRule = { retries: 2, to: 'SKIPPED', pauseHours: 6 };

export const UNEXPECTED_DRAFT_FAILURE_MESSAGE =
  'Something went wrong while writing this article. Requeue it to try again.';

/** How a failed draft or rewrite is handled, and what to tell a person when it is known. */
export function draftFailure(error: unknown): DraftFailureRule & { message: string | null } {
  const explained = error instanceof UserFacingError || error instanceof BudgetExceededError;
  const rule =
    error instanceof OpenRouterChatError
      ? DRAFT_FAILURE_RULES[error.failure]
      : explained
        ? EXPLAINED_FAILURE
        : UNEXPECTED_FAILURE;
  return { ...rule, message: explained ? error.message : null };
}

export type FailedDraftOutcome = { retry: true } | { retry: false; reason: string };

/**
 * Decide what happens to a claimed keyword whose draft failed, and do it.
 *
 * The rule that matters: a problem every keyword would hit (no key, no credit,
 * an outage) must not cost the owner their queue. Such a keyword goes back to
 * QUEUED and autopilot waits, with the reason on screen.
 */
export async function settleFailedDraft(
  db: PrismaClient,
  actor: Actor,
  input: { keywordId: string; error: unknown; /** Zero for the first one. */ attempt: number },
): Promise<FailedDraftOutcome> {
  const { keywordId, error, attempt } = input;
  const { organizationId } = actor;
  const rule = draftFailure(error);
  if (attempt < rule.retries) return { retry: true };

  const reason = rule.message ?? UNEXPECTED_DRAFT_FAILURE_MESSAGE;
  const { models } = await getSettings(db, organizationId);
  await db.$transaction(async (tx) => {
    const released = await releaseKeyword(tx, keywordId, rule.to, organizationId);
    if (released && rule.to === 'SKIPPED') {
      await recordKeywordSkipped(tx, actor, keywordId, reason);
    }
    if (rule.pauseHours === 0) return;

    const now = new Date();
    const value = AutopilotPauseSchema.parse({
      reason,
      model: models.draft,
      pausedAt: now.toISOString(),
      until: new Date(now.getTime() + rule.pauseHours * 60 * 60_000).toISOString(),
    });
    await tx.setting.upsert({
      where: { organizationId_key: { organizationId, key: AUTOPILOT_PAUSE_KEY } },
      create: { organizationId, key: AUTOPILOT_PAUSE_KEY, value },
      update: { value },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'autopilot.paused',
      entityType: 'Setting',
      entityId: AUTOPILOT_PAUSE_KEY,
      organizationId,
      metadata: { reason, until: value.until, keywordId, keyword: rule.to },
    });
  });
  return { retry: false, reason };
}

/** The entity an event is about. Its organisation is read from it, never from the payload. */
export type EventEntity =
  | { kind: 'site'; id: string }
  | { kind: 'keyword'; id: string }
  | { kind: 'article'; id: string }
  | { kind: 'brand'; id: string }
  | { kind: 'campaign'; id: string }
  | { kind: 'asset'; id: string };

export interface EventTenant {
  organizationId: string;
  brandId: string;
  /** Set for site, keyword and article entities. */
  siteId: string | null;
}

/** Tenant fields an event payload carries. Claims to check, never inputs to trust. */
export type EventTenantClaim = Partial<EventTenant>;

/**
 * An event names one tenant and its entity belongs to another. Nothing
 * legitimate sends one: the dashboard copies these fields from the entity. It
 * is either a bug or a forged event, and the step must stop rather than act in
 * either tenant. Deliberately vague about the real tenant: this message can end
 * up in run logs.
 */
export class EventTenantMismatchError extends Error {
  constructor(kind: EventEntity['kind'], id: string) {
    super(`Event does not match the organisation of ${kind} ${id}; refusing to act on it.`);
    this.name = 'EventTenantMismatchError';
  }
}

async function loadEventTenant(db: PrismaClient, entity: EventEntity): Promise<EventTenant | null> {
  const brandOrg = { select: { organizationId: true } } as const;
  switch (entity.kind) {
    case 'site': {
      const row = await db.site.findUnique({
        where: { id: entity.id },
        select: { id: true, brandId: true, brand: brandOrg },
      });
      return row
        ? { organizationId: row.brand.organizationId, brandId: row.brandId, siteId: row.id }
        : null;
    }
    case 'keyword':
    case 'article': {
      const select = {
        siteId: true,
        site: { select: { brandId: true, brand: brandOrg } },
      } as const;
      const row =
        entity.kind === 'keyword'
          ? await db.keyword.findUnique({ where: { id: entity.id }, select })
          : await db.article.findUnique({ where: { id: entity.id }, select });
      return row
        ? {
            organizationId: row.site.brand.organizationId,
            brandId: row.site.brandId,
            siteId: row.siteId,
          }
        : null;
    }
    case 'brand': {
      const row = await db.brand.findUnique({
        where: { id: entity.id },
        select: { id: true, organizationId: true },
      });
      return row ? { organizationId: row.organizationId, brandId: row.id, siteId: null } : null;
    }
    case 'campaign': {
      const row = await db.campaign.findUnique({
        where: { id: entity.id },
        select: { brandId: true, brand: brandOrg },
      });
      return row
        ? { organizationId: row.brand.organizationId, brandId: row.brandId, siteId: null }
        : null;
    }
    case 'asset': {
      const row = await db.mediaAsset.findUnique({
        where: { id: entity.id },
        select: { brandId: true, brand: brandOrg },
      });
      return row
        ? { organizationId: row.brand.organizationId, brandId: row.brandId, siteId: null }
        : null;
    }
  }
}

/**
 * The organisation (and brand, and site) an event's entity belongs to, read
 * from the database. Background steps act as `systemActorFor(organizationId)`
 * of the result, which makes API keys, settings and budget that tenant's.
 *
 * Any tenant field the payload carries is compared, and a difference throws
 * `EventTenantMismatchError`. Returns null when the entity no longer exists
 * (deleted while the event was queued), which callers treat as nothing to do.
 */
export async function resolveEventTenant(
  db: PrismaClient,
  entity: EventEntity,
  claimed: EventTenantClaim = {},
): Promise<EventTenant | null> {
  const tenant = await loadEventTenant(db, entity);
  if (!tenant) return null;
  const mismatch =
    (claimed.organizationId !== undefined && claimed.organizationId !== tenant.organizationId) ||
    (claimed.brandId !== undefined && claimed.brandId !== tenant.brandId) ||
    (claimed.siteId !== undefined && claimed.siteId !== tenant.siteId);
  if (mismatch) {
    throw new EventTenantMismatchError(entity.kind, entity.id);
  }
  return tenant;
}
