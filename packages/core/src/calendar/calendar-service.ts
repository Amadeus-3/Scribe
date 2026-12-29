import {
  AssetKind,
  type ArticleStatus,
  type AssetStatus,
  type KeywordStatus,
  type PrismaClient,
} from '@prisma/client';
import { z } from 'zod';
import { createAsset, requeueAsset } from '../assets/asset-service';
import { transitionAsset } from '../assets/asset-transitions';
import { recordAudit } from '../audit/audit-log';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { defaultTemplateForKind } from '../campaign/schemas';
import { loadClientAnswers, type ClientDecision } from '../client-share/client-share-service';
import { KeywordTermSchema } from '../domain/keyword';
import { UserFacingError } from '../domain/user-facing-error';
import { getFormatProfile, platformsOf } from '../formats/profiles';
import { claimKeyword, type ClaimedKeyword } from '../services/pipeline-service';
import {
  assertAssetInScope,
  assertKeywordInScope,
  assertSiteInScope,
  keywordWhere,
  mediaAssetWhere,
  resolveScope,
  type ScopeNarrowing,
} from '../tenancy/scope';
import { CalendarDateSchema, fromDbDate, toDbDate } from './calendar-date';

/**
 * The editorial calendar is a view over work that already exists elsewhere:
 * social pieces are MediaAssets and articles are Keywords (with their Article
 * once written). It schedules and starts work. It never approves or publishes.
 */
export const CALENDAR_STAGES = [
  'idea',
  'making',
  'review',
  'approved',
  'posted',
  'failed',
] as const;
export type CalendarStage = (typeof CALENDAR_STAGES)[number];

/** Articles go to the client's own site, shown as the "blog" channel. */
export const BLOG_CHANNEL = 'blog';

export type CalendarFormat = AssetKind | 'ARTICLE';

export interface CalendarEntry {
  type: 'asset' | 'article';
  /** MediaAsset id, or Keyword id for articles. */
  id: string;
  brandId: string;
  brandName: string;
  title: string;
  format: CalendarFormat;
  channels: string[];
  date: string | null;
  stage: CalendarStage;
  notes: string | null;
  /** What the client said about the current version, if it was shared. */
  client: ClientDecision | null;
  /** Why it stopped, when it did. */
  problem: string | null;
  /** Where to open it; null while an article is only an idea. */
  href: string | null;
}

export function assetStage(status: AssetStatus, postedAt: Date | null): CalendarStage {
  switch (status) {
    case 'PLANNED':
      return 'idea';
    case 'QUEUED':
    case 'GENERATING':
    case 'RENDERING':
      return 'making';
    case 'PENDING_REVIEW':
    case 'CHANGES_REQUESTED':
      return 'review';
    case 'APPROVED':
      return postedAt ? 'posted' : 'approved';
    case 'GENERATION_FAILED':
    case 'RENDER_FAILED':
    case 'REJECTED':
    case 'ARCHIVED':
      return 'failed';
  }
}

export function articleStage(
  keywordStatus: KeywordStatus,
  articleStatus: ArticleStatus | null,
): CalendarStage {
  if (!articleStatus) {
    if (keywordStatus === 'IN_PROGRESS') return 'making';
    return keywordStatus === 'SKIPPED' ? 'failed' : 'idea';
  }
  switch (articleStatus) {
    case 'QUEUED':
    case 'BRIEFED':
    case 'BRIEF_APPROVED':
    case 'DRAFTING':
    case 'DRAFTED':
    case 'QA_PASSED':
      return 'making';
    case 'PENDING_REVIEW':
    case 'CHANGES_REQUESTED':
      return 'review';
    case 'APPROVED':
    case 'PUBLISHING':
      return 'approved';
    case 'PUBLISHED':
      return 'posted';
    case 'QA_FAILED':
    case 'PUBLISH_FAILED':
    case 'REJECTED':
    case 'ARCHIVED':
      return 'failed';
  }
}

const ASSET_SELECT = {
  id: true,
  brandId: true,
  title: true,
  kind: true,
  status: true,
  formatProfiles: true,
  notes: true,
  renderError: true,
  scheduledOn: true,
  postedAt: true,
  brand: { select: { name: true } },
} as const;

const KEYWORD_SELECT = {
  id: true,
  term: true,
  status: true,
  scheduledOn: true,
  article: { select: { id: true, title: true, status: true } },
  site: { select: { brandId: true, brand: { select: { name: true } } } },
} as const;

const MAX_UNSCHEDULED = 50;

/** Everything dated inside the range, plus real work that still has no date. */
export async function listCalendar(
  db: PrismaClient,
  actor: Actor,
  range: { from: string; to: string },
  scope?: ScopeNarrowing,
): Promise<{ entries: CalendarEntry[]; unscheduled: CalendarEntry[] }> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'asset.read', s);
  authorize(actor, 'article.read', s);
  const between = {
    gte: toDbDate(CalendarDateSchema.parse(range.from)),
    lte: toDbDate(CalendarDateSchema.parse(range.to)),
  };

  const [assets, keywords, looseAssets, looseKeywords] = await Promise.all([
    db.mediaAsset.findMany({
      where: { ...mediaAssetWhere(s), scheduledOn: between, status: { not: 'ARCHIVED' } },
      select: ASSET_SELECT,
      orderBy: { createdAt: 'asc' },
    }),
    db.keyword.findMany({
      where: {
        ...keywordWhere(s),
        scheduledOn: between,
        NOT: { article: { status: 'ARCHIVED' } },
      },
      select: KEYWORD_SELECT,
      orderBy: { sourcedAt: 'asc' },
    }),
    db.mediaAsset.findMany({
      where: {
        ...mediaAssetWhere(s),
        scheduledOn: null,
        postedAt: null,
        status: { notIn: ['ARCHIVED', 'REJECTED'] },
      },
      select: ASSET_SELECT,
      orderBy: { createdAt: 'desc' },
      take: MAX_UNSCHEDULED,
    }),
    // Only articles that exist. The keyword queue can hold hundreds of terms
    // nobody has decided to write, and they would bury the real work.
    db.keyword.findMany({
      where: {
        ...keywordWhere(s),
        scheduledOn: null,
        article: { status: { notIn: ['ARCHIVED', 'REJECTED', 'PUBLISHED'] } },
      },
      select: KEYWORD_SELECT,
      orderBy: { sourcedAt: 'desc' },
      take: MAX_UNSCHEDULED,
    }),
  ]);

  const problems = await loadArticleProblems(
    db,
    keywords.filter((row) => row.status === 'SKIPPED' && !row.article).map((row) => row.id),
  );

  const answers = await loadClientAnswers(
    db,
    actor,
    {
      assetIds: [...assets, ...looseAssets].map((row) => row.id),
      articleIds: [...keywords, ...looseKeywords].flatMap((row) => row.article?.id ?? []),
    },
    s,
  );

  type AssetRow = (typeof assets)[number];
  type KeywordRow = (typeof keywords)[number];
  const fromAsset = (row: AssetRow): CalendarEntry => ({
    type: 'asset',
    id: row.id,
    brandId: row.brandId,
    brandName: row.brand.name,
    title: row.title,
    format: row.kind,
    channels: platformsOf(row.formatProfiles),
    date: row.scheduledOn ? fromDbDate(row.scheduledOn) : null,
    stage: assetStage(row.status, row.postedAt),
    notes: row.notes,
    client: answers.get(`asset:${row.id}`)?.decision ?? null,
    problem: row.renderError,
    href: `/assets/${row.id}`,
  });
  const fromKeyword = (row: KeywordRow): CalendarEntry => ({
    type: 'article',
    id: row.id,
    brandId: row.site.brandId,
    brandName: row.site.brand.name,
    title: row.article?.title ?? row.term,
    format: 'ARTICLE',
    channels: [BLOG_CHANNEL],
    date: row.scheduledOn ? fromDbDate(row.scheduledOn) : null,
    stage: articleStage(row.status, row.article?.status ?? null),
    notes: null,
    client: row.article ? (answers.get(`article:${row.article.id}`)?.decision ?? null) : null,
    problem: problems.get(row.id) ?? null,
    href: row.article ? `/articles/${row.article.id}` : null,
  });

  return {
    entries: [...keywords.map(fromKeyword), ...assets.map(fromAsset)],
    unscheduled: [...looseKeywords.map(fromKeyword), ...looseAssets.map(fromAsset)],
  };
}

const FailureMetadataSchema = z.object({ error: z.string() });

/** A keyword has no error column; the drafter records why it gave up in the audit log. */
async function loadArticleProblems(
  db: PrismaClient,
  keywordIds: string[],
): Promise<Map<string, string>> {
  const problems = new Map<string, string>();
  if (keywordIds.length === 0) return problems;
  const rows = await db.auditLog.findMany({
    where: {
      entityType: 'Keyword',
      entityId: { in: keywordIds },
      action: 'keyword.autopilotFailed',
    },
    orderBy: { createdAt: 'asc' },
    select: { entityId: true, metadata: true },
  });
  // Oldest first, so the latest reason is the one that stays.
  for (const row of rows) {
    const parsed = FailureMetadataSchema.safeParse(row.metadata);
    if (parsed.success) problems.set(row.entityId, parsed.data.error);
  }
  return problems;
}

export const PlanEntryInputSchema = z.discriminatedUnion('format', [
  z.object({
    format: z.literal('ARTICLE'),
    siteId: z.string().min(1, 'Choose the site this article is for.'),
    title: KeywordTermSchema,
    date: CalendarDateSchema,
  }),
  z.object({
    format: z.nativeEnum(AssetKind),
    brandId: z.string().min(1),
    title: z.string().trim().min(1, 'Give it a topic.').max(200),
    date: CalendarDateSchema,
    notes: z.string().trim().max(2000).optional(),
    language: z.string().trim().min(2).max(16).default('en'),
    formatProfiles: z.array(z.string()).min(1, 'Choose at least one channel.'),
  }),
]);

/** Put an idea on the calendar. Nothing is written, and nothing is spent, yet. */
export async function planEntry(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
  scope?: ScopeNarrowing,
): Promise<{ type: CalendarEntry['type']; id: string }> {
  const input = PlanEntryInputSchema.parse(rawInput);
  const s = resolveScope(actor, scope);

  if (input.format !== 'ARTICLE') {
    const { format, date, formatProfiles, ...rest } = input;
    if (formatProfiles.some((id) => !getFormatProfile(id)?.kinds.includes(format))) {
      throw new UserFacingError('One of the chosen channels cannot show this format.');
    }
    const asset = await createAsset(
      db,
      actor,
      {
        ...defaultTemplateForKind(format),
        ...rest,
        kind: format,
        formatProfiles,
        scheduledOn: date,
        planned: true,
      },
      s,
    );
    return { type: 'asset', id: asset.id };
  }

  const site = await assertSiteInScope(db, input.siteId, s);
  const tenant = { organizationId: site.organizationId, brandId: site.brandId };
  authorize(actor, 'keyword.create', tenant);
  const scheduledOn = toDbDate(input.date);

  return db.$transaction(async (tx) => {
    const existing = await tx.keyword.findUnique({
      where: { siteId_term: { siteId: site.id, term: input.title } },
      include: { article: { select: { id: true } } },
    });
    if (existing?.article) {
      throw new UserFacingError('This site already has an article on that topic.');
    }
    const keyword = existing
      ? await tx.keyword.update({ where: { id: existing.id }, data: { scheduledOn } })
      : await tx.keyword.create({
          data: { siteId: site.id, term: input.title, source: 'manual_seed', scheduledOn },
        });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'calendar.planned',
      entityType: 'Keyword',
      entityId: keyword.id,
      ...tenant,
      metadata: { term: keyword.term, date: input.date },
    });
    return { type: 'article', id: keyword.id };
  });
}

export const CalendarEntryRefSchema = z.object({
  type: z.enum(['asset', 'article']),
  id: z.string().min(1),
});
export type CalendarEntryRef = z.infer<typeof CalendarEntryRefSchema>;

/** Give an entry another day, or none. */
export async function moveEntry(
  db: PrismaClient,
  actor: Actor,
  rawRef: unknown,
  rawDate: unknown,
  scope?: ScopeNarrowing,
): Promise<void> {
  const ref = CalendarEntryRefSchema.parse(rawRef);
  const date = CalendarDateSchema.nullable().parse(rawDate);
  const scheduledOn = date ? toDbDate(date) : null;
  const s = resolveScope(actor, scope);
  const scoped =
    ref.type === 'asset'
      ? await assertAssetInScope(db, ref.id, s)
      : await assertKeywordInScope(db, ref.id, s);
  const tenant = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  authorize(actor, ref.type === 'asset' ? 'asset.edit' : 'article.edit', tenant);

  await db.$transaction(async (tx) => {
    if (ref.type === 'asset') {
      await tx.mediaAsset.update({ where: { id: ref.id }, data: { scheduledOn } });
    } else {
      await tx.keyword.update({ where: { id: ref.id }, data: { scheduledOn } });
    }
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'calendar.moved',
      entityType: ref.type === 'asset' ? 'MediaAsset' : 'Keyword',
      entityId: ref.id,
      ...tenant,
      metadata: { date },
    });
  });
}

/** What the caller must ask the worker to do. Core sends no events itself. */
export type WriteRequest =
  | {
      type: 'asset';
      organizationId: string;
      brandId: string;
      assetId: string;
      mode: 'generate' | 'render';
    }
  | { type: 'article'; keyword: ClaimedKeyword };

/** Turn an idea into work. Also the retry for one that failed. */
export async function startEntry(
  db: PrismaClient,
  actor: Actor,
  rawRef: unknown,
  scope?: ScopeNarrowing,
): Promise<WriteRequest> {
  const ref = CalendarEntryRefSchema.parse(rawRef);
  const s = resolveScope(actor, scope);
  if (ref.type === 'asset') {
    const { asset, organizationId, mode } = await requeueAsset(db, actor, ref.id, s);
    return { type: 'asset', organizationId, brandId: asset.brandId, assetId: asset.id, mode };
  }

  const scoped = await assertKeywordInScope(db, ref.id, s);
  const tenant = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  authorize(actor, 'article.create', tenant);
  const guide = await db.styleGuide.findUnique({
    where: { siteId: scoped.siteId },
    select: { id: true },
  });
  // The drafter refuses to write without one, so say it before claiming.
  if (!guide) throw new UserFacingError('Add a style guide to this site before writing articles.');

  const keyword = await claimKeyword(db, ref.id, scoped.organizationId);
  if (!keyword) throw new UserFacingError('This article is already being written.');
  await recordAudit(db, {
    ...auditActorFields(actor),
    action: 'calendar.articleStarted',
    entityType: 'Keyword',
    entityId: keyword.id,
    ...tenant,
    metadata: { term: keyword.term },
  });
  return { type: 'article', keyword };
}

/**
 * Drop an idea nobody has started. A keyword goes back to the site's queue
 * instead of being deleted, because it may have come from keyword research.
 */
export async function removeIdea(
  db: PrismaClient,
  actor: Actor,
  rawRef: unknown,
  scope?: ScopeNarrowing,
): Promise<void> {
  const ref = CalendarEntryRefSchema.parse(rawRef);
  const s = resolveScope(actor, scope);
  if (ref.type === 'article') {
    await moveEntry(db, actor, ref, null, s);
    return;
  }
  const scoped = await assertAssetInScope(db, ref.id, s);
  authorize(actor, 'asset.archive', {
    organizationId: scoped.organizationId,
    brandId: scoped.brandId,
  });
  const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: ref.id } });
  if (asset.status !== 'PLANNED') throw new UserFacingError('Only ideas can be removed from here.');
  await transitionAsset(db, asset, 'ARCHIVED', actor, {
    action: 'calendar.ideaRemoved',
    organizationId: scoped.organizationId,
  });
}

/**
 * Record that a person posted an approved piece. Plurafold does not post to social
 * networks, so this is bookkeeping and triggers nothing.
 */
export async function setAssetPosted(
  db: PrismaClient,
  actor: Actor,
  assetId: string,
  posted: boolean,
  scope?: ScopeNarrowing,
): Promise<void> {
  const scoped = await assertAssetInScope(db, assetId, resolveScope(actor, scope));
  const tenant = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  authorize(actor, 'asset.export', tenant);
  await db.$transaction(async (tx) => {
    const updated = await tx.mediaAsset.updateMany({
      where: { id: assetId, status: 'APPROVED' },
      data: { postedAt: posted ? new Date() : null },
    });
    if (updated.count !== 1) throw new UserFacingError('Approve it before marking it as posted.');
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: posted ? 'asset.markedPosted' : 'asset.unmarkedPosted',
      entityType: 'MediaAsset',
      entityId: assetId,
      ...tenant,
    });
  });
}
