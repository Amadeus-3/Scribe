import type { Prisma, PrismaClient } from '@prisma/client';
import { z } from 'zod';
import type { ChatFetch } from '../ai/openrouter-chat';
import { recordAudit } from '../audit/audit-log';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { assertWithinBudget, computeTextCostUsd, recordUsage } from '../cost/usage';
import type { Db } from '../db/types';
import { getSettings } from '../domain/settings';
import { UserFacingError } from '../domain/user-facing-error';
import { logger } from '../observability/logger';
import { assertAiReady, claimArticleKeyword } from '../services/article-service';
import type { ClaimedKeyword } from '../services/pipeline-service';
import {
  CrossTenantAccessError,
  assertBrandInScope,
  resolveScope,
  type ScopeNarrowing,
  type TenantScope,
} from '../tenancy/scope';
import { insertCampaign, type CampaignDTO } from './campaign-service';
import { loadIdeaContext } from './idea-context';
import { suggestCampaignIdeasWithLlm } from './idea-generator';
import { closestTitle } from './idea-overlap';
import {
  CampaignIdeaSchema,
  channelsForKind,
  hasSocialPiece,
  type CampaignIdea,
  type IdeaPiece,
} from './idea-schemas';
import { CreateCampaignInputSchema, defaultTemplateForKind } from './schemas';

/** How many waiting ideas a page shows; older ones appear as newer ones go. */
const MAX_SHOWN = 12;

export const SuggestCampaignIdeasInputSchema = z.object({
  brandId: z.string().min(1),
  goal: z.string().trim().max(1000).optional(),
  language: z.string().trim().min(2).max(16).optional(),
});

/** Existing work a piece comes close to. */
export interface IdeaOverlap {
  /** `taken`: its exact keyword has an article, so it cannot be created as it is. */
  with: 'taken' | 'article' | 'waiting' | 'piece';
  title: string;
}

export interface CampaignIdeaDTO extends Omit<CampaignIdea, 'pieces'> {
  id: string;
  brandId: string;
  brandName: string;
  /** What the person asked for, when they wrote a goal. */
  request: string | null;
  createdAt: Date;
  /** Where its articles can go: sites with a style guide. */
  sites: Array<{ id: string; name: string }>;
  pieces: Array<IdeaPiece & { overlap: IdeaOverlap | null }>;
}

/** Sites of a brand that can publish an article: drafting needs a style guide. */
function listArticleSites(db: Db, brandId: string): Promise<Array<{ id: string; name: string }>> {
  return db.site.findMany({
    where: { brandId, status: 'ACTIVE', styleGuide: { isNot: null } },
    orderBy: { createdAt: 'asc' },
    select: { id: true, name: true },
  });
}

/**
 * Ask for campaign ideas and keep them, so a refresh does not lose a paid
 * answer. Nothing else changes: a campaign only exists once a person creates it
 * from an idea.
 */
export async function suggestCampaignIdeas(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
  provider: { apiKey?: string; fetchFn?: ChatFetch },
  scope?: ScopeNarrowing,
): Promise<{ created: number }> {
  const input = SuggestCampaignIdeasInputSchema.parse(rawInput);
  const s = resolveScope(actor, scope);
  const { id: brandId, organizationId } = await assertBrandInScope(db, input.brandId, s);
  const tenant = { organizationId, brandId };
  authorize(actor, 'campaign.create', tenant);

  const [brand, settings, sites, context] = await Promise.all([
    db.brand.findUniqueOrThrow({
      where: { id: brandId },
      select: { name: true, languages: true },
    }),
    getSettings(db, organizationId),
    listArticleSites(db, brandId),
    loadIdeaContext(db, actor, brandId, tenant),
  ]);
  const goal = input.goal || undefined;
  if (!context.knowsBrand && !goal) {
    throw new UserFacingError(
      `There is too little about ${brand.name} to suggest anything useful. Write what the campaign should do, or fill in the brand kit first.`,
    );
  }

  const model = settings.models.ideas;
  const { ideas, reviewed } = await suggestCampaignIdeasWithLlm({
    apiKey: provider.apiKey,
    fetchFn: provider.fetchFn,
    model,
    reference: context.reference,
    goal,
    language: input.language ?? brand.languages[0] ?? 'en',
    today: new Date().toISOString().slice(0, 10),
    allowArticles: sites.length > 0,
    beforeCall: () => assertWithinBudget(db, { organizationId }),
    onUsage: (usage) =>
      recordUsage(db, {
        ...tenant,
        provider: 'openrouter',
        model,
        purpose: 'campaign_suggest',
        usage,
        costUsd: computeTextCostUsd(settings.pricing, model, usage),
      }),
  });

  await db.$transaction(async (tx) => {
    await tx.campaignSuggestion.createMany({
      data: ideas.map((idea) => ({
        brandId,
        request: goal ?? null,
        payload: CampaignIdeaSchema.parse(idea) as Prisma.InputJsonValue,
        createdById: actor.id,
      })),
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'campaign.ideasSuggested',
      entityType: 'Brand',
      entityId: brandId,
      ...tenant,
      metadata: { model, ideas: ideas.length, reviewed },
    });
  });
  return { created: ideas.length };
}

/** The ideas waiting for a decision, newest first. */
export async function listCampaignIdeas(
  db: PrismaClient,
  actor: Actor,
  scope?: ScopeNarrowing,
): Promise<CampaignIdeaDTO[]> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'campaign.read', s);
  const rows = await db.campaignSuggestion.findMany({
    where: {
      status: 'pending',
      brand: { organizationId: s.organizationId },
      ...(s.brandId ? { brandId: s.brandId } : {}),
    },
    orderBy: [{ createdAt: 'desc' }, { id: 'asc' }],
    take: MAX_SHOWN,
    include: { brand: { select: { name: true } } },
  });

  const brandIds = [...new Set(rows.map(({ brandId }) => brandId))];
  const known = new Map(
    await Promise.all(
      brandIds.map(
        async (brandId) =>
          [
            brandId,
            {
              work: await loadExistingWork(db, brandId),
              sites: await listArticleSites(db, brandId),
            },
          ] as const,
      ),
    ),
  );

  return rows.flatMap((row) => {
    const idea = CampaignIdeaSchema.safeParse(row.payload);
    const about = known.get(row.brandId);
    if (!idea.success || !about) {
      logger.warn({ suggestionId: row.id }, 'saved campaign idea cannot be read');
      return [];
    }
    return [
      {
        ...idea.data,
        id: row.id,
        brandId: row.brandId,
        brandName: row.brand.name,
        request: row.request,
        createdAt: row.createdAt,
        sites: about.sites,
        pieces: idea.data.pieces.map((piece) => ({
          ...piece,
          overlap: findOverlap(piece, about.work),
        })),
      },
    ];
  });
}

interface ExistingWork {
  /** Every keyword with an article, dropped ones included, by lower-case term. */
  taken: Map<string, string>;
  articles: string[];
  waiting: string[];
  pieces: string[];
}

async function loadExistingWork(db: Db, brandId: string): Promise<ExistingWork> {
  const site = { brandId };
  const [posts, articles, keywords, assets] = await Promise.all([
    db.sitePost.findMany({ where: { site }, select: { title: true } }),
    db.article.findMany({
      where: { site },
      select: { title: true, status: true, keyword: { select: { term: true } } },
    }),
    db.keyword.findMany({
      where: { site, status: { in: ['QUEUED', 'IN_PROGRESS'] }, article: { is: null } },
      select: { term: true, status: true },
    }),
    db.mediaAsset.findMany({
      where: { brandId, status: { notIn: ['ARCHIVED', 'REJECTED'] } },
      select: { title: true },
    }),
  ]);
  return {
    taken: new Map(
      articles.map(({ title, keyword }) => [keyword.term.toLowerCase(), title ?? keyword.term]),
    ),
    articles: [
      ...articles
        .filter(({ status }) => status !== 'REJECTED' && status !== 'ARCHIVED')
        .flatMap(({ title, keyword }) => [title ?? keyword.term, keyword.term]),
      ...posts.map(({ title }) => title),
      ...keywords.filter(({ status }) => status === 'IN_PROGRESS').map(({ term }) => term),
    ],
    waiting: keywords.filter(({ status }) => status === 'QUEUED').map(({ term }) => term),
    pieces: assets.map(({ title }) => title),
  };
}

function findOverlap(piece: IdeaPiece, work: ExistingWork): IdeaOverlap | null {
  // A social piece may lead to an article on the same subject; that is the point.
  if (piece.kind !== 'ARTICLE') {
    const title = closestTitle([piece.title], work.pieces);
    return title ? { with: 'piece', title } : null;
  }
  const keyword = piece.searchPhrase ?? piece.title;
  const taken = work.taken.get(keyword.toLowerCase());
  if (taken) return { with: 'taken', title: taken };
  const phrases = [piece.title, keyword];
  const article = closestTitle(phrases, work.articles);
  if (article) return { with: 'article', title: article };
  // Writing the very topic that waits is what the queue is for.
  if (work.waiting.some((term) => term.toLowerCase() === keyword.toLowerCase())) return null;
  const waiting = closestTitle(phrases, work.waiting);
  return waiting ? { with: 'waiting', title: waiting } : null;
}

/** The suggestion's brand, or the same 404 for missing and for someone else's. */
async function assertIdeaInScope(
  db: Db,
  suggestionId: string,
  scope: TenantScope,
): Promise<{ organizationId: string; brandId: string }> {
  const row = await db.campaignSuggestion.findUnique({
    where: { id: suggestionId },
    select: { brandId: true, brand: { select: { organizationId: true } } },
  });
  if (
    !row ||
    row.brand.organizationId !== scope.organizationId ||
    (scope.brandId && row.brandId !== scope.brandId)
  ) {
    throw new CrossTenantAccessError('Campaign idea not found.');
  }
  return { organizationId: row.brand.organizationId, brandId: row.brandId };
}

const GONE_MESSAGE = 'This idea was already used or dismissed. Refresh the page.';

/** Compare-and-set, so two clicks can never act on one idea twice. */
async function settleIdea(
  tx: Prisma.TransactionClient,
  actor: Actor,
  tenant: { organizationId: string; brandId: string },
  suggestionId: string,
  to: 'used' | 'dismissed',
): Promise<void> {
  const { count } = await tx.campaignSuggestion.updateMany({
    where: { id: suggestionId, status: 'pending' },
    data: { status: to },
  });
  if (count !== 1) throw new UserFacingError(GONE_MESSAGE);
  await recordAudit(tx, {
    ...auditActorFields(actor),
    action: to === 'used' ? 'campaign.ideaUsed' : 'campaign.ideaDismissed',
    entityType: 'CampaignSuggestion',
    entityId: suggestionId,
    ...tenant,
  });
}

export async function dismissCampaignIdea(
  db: PrismaClient,
  actor: Actor,
  suggestionId: string,
  scope?: ScopeNarrowing,
): Promise<void> {
  const tenant = await assertIdeaInScope(db, suggestionId, resolveScope(actor, scope));
  authorize(actor, 'campaign.create', tenant);
  await db.$transaction((tx) => settleIdea(tx, actor, tenant, suggestionId, 'dismissed'));
}

export const CreateCampaignFromIdeaInputSchema = z.object({
  suggestionId: z.string().min(1),
  /** Where the articles go. Left out, the brand's first site that can take them. */
  siteId: z.string().min(1).optional(),
  /** The idea as the person left it. Checked like any other input. */
  idea: CampaignIdeaSchema.superRefine(({ pieces }, ctx) => {
    if (!hasSocialPiece(pieces)) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        message:
          'Keep at least one post, carousel, story or reel. An article alone can be written from its site.',
      });
    }
    for (const { kind, title, channels } of pieces) {
      if (kind === 'ARTICLE') continue;
      const possible = channelsForKind(kind);
      if (channels.length === 0 || channels.some((channel) => !possible.includes(channel))) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          message: `Pick a channel for “${title}”.`,
        });
      }
    }
  }),
});

/**
 * Turn an idea, as the person edited it, into a campaign and claim its articles.
 * All or nothing. The caller then asks the worker to write; every piece still
 * goes through the normal checks and human review.
 */
export async function createCampaignFromIdea(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
  scope?: ScopeNarrowing,
): Promise<{ campaign: CampaignDTO; articles: ClaimedKeyword[] }> {
  const { suggestionId, siteId, idea } = CreateCampaignFromIdeaInputSchema.parse(rawInput);
  const tenant = await assertIdeaInScope(db, suggestionId, resolveScope(actor, scope));
  authorize(actor, 'campaign.create', tenant);

  const articles = idea.pieces.filter(({ kind }) => kind === 'ARTICLE');
  const social = idea.pieces.flatMap((piece) =>
    piece.kind === 'ARTICLE' ? [] : [{ ...piece, kind: piece.kind }],
  );
  let articleSite: { siteId: string; brandId: string; organizationId: string } | null = null;
  if (articles.length > 0) {
    authorize(actor, 'article.create', tenant);
    const sites = await listArticleSites(db, tenant.brandId);
    const site = siteId ? sites.find(({ id }) => id === siteId) : sites[0];
    if (!site) {
      throw new UserFacingError(
        'This brand has no site with a style guide, so its articles cannot be written. Untick them or add a style guide.',
      );
    }
    articleSite = { ...tenant, siteId: site.id };
  }
  await assertAiReady(db, tenant.organizationId);

  const input = CreateCampaignInputSchema.parse({
    brandId: tenant.brandId,
    title: idea.title,
    source: 'SUGGESTION',
    notes: [
      idea.idea,
      idea.goal ? `Goal: ${idea.goal}` : '',
      idea.why ? `Why now: ${idea.why}` : '',
    ]
      .filter(Boolean)
      .join('\n')
      .slice(0, 2000),
    plan: social.map(({ kind, title, angle, channels }) => ({
      ...defaultTemplateForKind(kind),
      kind,
      title,
      notes: angle || undefined,
      formatProfiles: channels,
      language: idea.language,
    })),
  });

  return db.$transaction(async (tx) => {
    await settleIdea(tx, actor, tenant, suggestionId, 'used');
    const campaign = await insertCampaign(tx, actor, tenant, input);
    const claimed: ClaimedKeyword[] = [];
    for (const { title, angle, searchPhrase } of articles) {
      if (!articleSite) break;
      try {
        claimed.push(
          await claimArticleKeyword(
            tx,
            actor,
            articleSite,
            { term: searchPhrase ?? title },
            {
              campaignId: campaign.id,
              notes: [
                `Working title: ${title}`,
                angle ? `What it should say: ${angle}` : '',
                // A style guide need not name a language, and this may not be the usual one.
                `Write it in the language "${idea.language}".`,
              ]
                .filter(Boolean)
                .join('\n'),
            },
          ),
        );
      } catch (e) {
        // Several articles are asked for at once, so say which one is in the way.
        if (e instanceof UserFacingError) {
          throw new UserFacingError(`“${title}”: ${e.message}`, { cause: e });
        }
        throw e;
      }
    }
    return { campaign, articles: claimed };
  });
}
