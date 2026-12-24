import type {
  ArticleStatus,
  AssetKind,
  AssetStatus,
  Prisma,
  PrismaClient,
  ReviewDecision,
} from '@prisma/client';
import { z } from 'zod';
import { requestAssetChanges, requeueAsset } from '../assets/asset-service';
import { transitionAsset } from '../assets/asset-transitions';
import { PlatformCopySchema } from '../assets/specs';
import { recordAudit } from '../audit/audit-log';
import { authorize, type Actor } from '../auth/authorize';
import { generateTokenSecret, hashTokenSecret } from '../auth/auth-token';
import { auditActorFields, systemActorFor } from '../auth/system-actor';
import { fromDbDate } from '../calendar/calendar-date';
import { UserFacingError } from '../domain/user-facing-error';
import { getFormatProfile } from '../formats/profiles';
import { getMediaFileBytes, type MediaFileDTO } from '../media/media-service';
import type { MediaStorage } from '../media/storage';
import { getArticleImageFile, type ArticleImageFile } from '../services/article-image-file';
import {
  CrossTenantAccessError,
  articleWhere,
  assertAssetInScope,
  assertBrandInScope,
  brandWhere,
  mediaAssetWhere,
  resolveScope,
  type ScopeNarrowing,
  type TenantScope,
} from '../tenancy/scope';

/**
 * Client approval links.
 *
 * A link is a capability: whoever holds it can read the chosen pieces and leave
 * feedback until it expires or is turned off. It grants nothing else. Feedback
 * is advice to the team. It never approves, publishes or changes a piece, so
 * the human gate (Spec §10.1.1) is exactly as strong as without links.
 */
export type ClientDecision = Extract<ReviewDecision, 'APPROVED' | 'CHANGES_REQUESTED'>;

/** A social piece is shown once the team approved it, and hidden while reworked. */
const VISIBLE_ASSET: ReadonlySet<AssetStatus> = new Set<AssetStatus>(['APPROVED']);

/**
 * Approving an article sends it to the CMS, so a client has to see it before
 * that. Choosing it for the link is the team's decision to show it.
 */
const VISIBLE_ARTICLE: ReadonlySet<ArticleStatus> = new Set<ArticleStatus>([
  'PENDING_REVIEW',
  'APPROVED',
  'PUBLISHING',
  'PUBLISH_FAILED',
  'PUBLISHED',
]);

/** Stops a leaked link from being used to fill the database. */
const MAX_ANSWERS_PER_PIECE = 50;
const MAX_PIECES = 60;

// ── For the team ────────────────────────────────────────────────────────────

export interface ShareCandidate {
  type: 'asset' | 'article';
  id: string;
  title: string;
  format: AssetKind | 'ARTICLE';
  date: string | null;
}

/** Pieces that can go on a new link for this client, in calendar order. */
export async function listShareCandidates(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope?: ScopeNarrowing,
): Promise<ShareCandidate[]> {
  const brand = await assertBrandInScope(db, brandId, resolveScope(actor, scope));
  const tenant = { organizationId: brand.organizationId, brandId };
  authorize(actor, 'clientShare.manage', tenant);
  const [assets, articles] = await Promise.all([
    db.mediaAsset.findMany({
      where: { ...mediaAssetWhere(tenant), status: 'APPROVED', postedAt: null },
      select: { id: true, title: true, kind: true, scheduledOn: true },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    db.article.findMany({
      where: {
        ...articleWhere(tenant),
        status: { in: ['PENDING_REVIEW', 'APPROVED', 'PUBLISH_FAILED'] },
      },
      select: { id: true, title: true, keyword: { select: { term: true, scheduledOn: true } } },
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
  ]);
  return [
    ...assets.map(
      (asset): ShareCandidate => ({
        type: 'asset',
        id: asset.id,
        title: asset.title,
        format: asset.kind,
        date: asset.scheduledOn ? fromDbDate(asset.scheduledOn) : null,
      }),
    ),
    ...articles.map(
      (article): ShareCandidate => ({
        type: 'article',
        id: article.id,
        title: article.title ?? article.keyword.term,
        format: 'ARTICLE',
        date: article.keyword.scheduledOn ? fromDbDate(article.keyword.scheduledOn) : null,
      }),
    ),
  ].sort(byDate);
}

function byDate(a: { date: string | null }, b: { date: string | null }): number {
  return (a.date ?? '9999').localeCompare(b.date ?? '9999');
}

export const CreateClientShareInputSchema = z
  .object({
    brandId: z.string().min(1),
    title: z.string().trim().min(1, 'Give the link a title.').max(120),
    expiresInDays: z.coerce.number().int().min(1).max(90).default(30),
    assetIds: z.array(z.string().min(1)).max(MAX_PIECES).default([]),
    articleIds: z.array(z.string().min(1)).max(MAX_PIECES).default([]),
  })
  .refine((input) => input.assetIds.length + input.articleIds.length > 0, {
    message: 'Choose at least one piece to share.',
  });

/** Create a link. The returned token is the only copy that will ever exist. */
export async function createClientShare(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
  scope?: ScopeNarrowing,
  now: Date = new Date(),
): Promise<{ id: string; token: string }> {
  const input = CreateClientShareInputSchema.parse(rawInput);
  const assetIds = [...new Set(input.assetIds)];
  const articleIds = [...new Set(input.articleIds)];
  const brand = await assertBrandInScope(db, input.brandId, resolveScope(actor, scope));
  const tenant = { organizationId: brand.organizationId, brandId: brand.id };
  authorize(actor, 'clientShare.manage', tenant);

  // Counting inside the brand is what stops one client's link from carrying
  // another client's work.
  const [assets, articles] = await Promise.all([
    db.mediaAsset.count({
      where: {
        id: { in: assetIds },
        ...mediaAssetWhere(tenant),
        status: { in: [...VISIBLE_ASSET] },
      },
    }),
    db.article.count({
      where: {
        id: { in: articleIds },
        ...articleWhere(tenant),
        status: { in: [...VISIBLE_ARTICLE] },
      },
    }),
  ]);
  if (assets !== assetIds.length || articles !== articleIds.length) {
    throw new UserFacingError(
      'One of the pieces is no longer ready to share. Reload the page and choose again.',
    );
  }

  const token = generateTokenSecret();
  return db.$transaction(async (tx) => {
    const share = await tx.clientShare.create({
      data: {
        brandId: brand.id,
        title: input.title,
        tokenHash: hashTokenSecret(token),
        expiresAt: daysFrom(now, input.expiresInDays),
        createdById: actor.id,
        items: {
          create: [
            ...assetIds.map((assetId) => ({ assetId })),
            ...articleIds.map((articleId) => ({ articleId })),
          ],
        },
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'clientShare.created',
      entityType: 'ClientShare',
      entityId: share.id,
      ...tenant,
      metadata: {
        title: share.title,
        pieces: assetIds.length + articleIds.length,
        expiresAt: share.expiresAt.toISOString(),
      },
    });
    return { id: share.id, token };
  });
}

function daysFrom(now: Date, days: number): Date {
  return new Date(now.getTime() + days * 24 * 60 * 60 * 1000);
}

/** A link of another organisation (or brand, when narrowed) is reported as missing. */
async function assertShareInScope(
  db: PrismaClient,
  shareId: string,
  scope: TenantScope,
): Promise<{ id: string; brandId: string; organizationId: string }> {
  const share = await db.clientShare.findUnique({
    where: { id: shareId },
    select: { id: true, brandId: true, brand: { select: { organizationId: true } } },
  });
  if (
    !share ||
    share.brand.organizationId !== scope.organizationId ||
    (scope.brandId && share.brandId !== scope.brandId)
  ) {
    throw new CrossTenantAccessError('Link not found.');
  }
  return { id: share.id, brandId: share.brandId, organizationId: share.brand.organizationId };
}

/**
 * Issue a new secret for a link that was lost or went to the wrong person. The
 * old one stops working at once; the pieces and the answers stay.
 */
export async function replaceClientShareToken(
  db: PrismaClient,
  actor: Actor,
  shareId: string,
  scope?: ScopeNarrowing,
  now: Date = new Date(),
): Promise<{ token: string }> {
  const { id, ...tenant } = await assertShareInScope(db, shareId, resolveScope(actor, scope));
  authorize(actor, 'clientShare.manage', tenant);
  const token = generateTokenSecret();
  await db.$transaction(async (tx) => {
    await tx.clientShare.update({
      where: { id },
      data: { tokenHash: hashTokenSecret(token), revokedAt: null, expiresAt: daysFrom(now, 30) },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'clientShare.replaced',
      entityType: 'ClientShare',
      entityId: id,
      ...tenant,
    });
  });
  return { token };
}

export async function revokeClientShare(
  db: PrismaClient,
  actor: Actor,
  shareId: string,
  scope?: ScopeNarrowing,
): Promise<void> {
  const { id, ...tenant } = await assertShareInScope(db, shareId, resolveScope(actor, scope));
  authorize(actor, 'clientShare.manage', tenant);
  await db.$transaction(async (tx) => {
    await tx.clientShare.update({ where: { id }, data: { revokedAt: new Date() } });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'clientShare.revoked',
      entityType: 'ClientShare',
      entityId: id,
      ...tenant,
    });
  });
}

const ITEM_INCLUDE = {
  asset: {
    select: {
      id: true,
      title: true,
      kind: true,
      status: true,
      currentVersion: true,
      scheduledOn: true,
      language: true,
      copy: true,
      outputs: { orderBy: { index: 'asc' } },
    },
  },
  article: {
    select: {
      id: true,
      title: true,
      status: true,
      currentVersion: true,
      metaDescription: true,
      contentMarkdown: true,
      imageMimeType: true,
      keyword: { select: { term: true, scheduledOn: true } },
    },
  },
  feedback: { orderBy: { createdAt: 'desc' }, take: 1 },
} satisfies Prisma.ClientShareItemInclude;

type ItemRow = Prisma.ClientShareItemGetPayload<{ include: typeof ITEM_INCLUDE }>;

interface PieceSummary {
  title: string;
  format: AssetKind | 'ARTICLE';
  date: string | null;
  version: number;
  visible: boolean;
}

function summarize(item: ItemRow): PieceSummary | null {
  if (item.asset) {
    const { asset } = item;
    return {
      title: asset.title,
      format: asset.kind,
      date: asset.scheduledOn ? fromDbDate(asset.scheduledOn) : null,
      version: asset.currentVersion,
      visible: VISIBLE_ASSET.has(asset.status),
    };
  }
  if (item.article) {
    const { article } = item;
    return {
      title: article.title ?? article.keyword.term,
      format: 'ARTICLE',
      date: article.keyword.scheduledOn ? fromDbDate(article.keyword.scheduledOn) : null,
      version: article.currentVersion,
      visible: VISIBLE_ARTICLE.has(article.status),
    };
  }
  return null;
}

export interface ClientAnswer {
  id: string;
  decision: ClientDecision;
  clientName: string;
  comment: string | null;
  createdAt: Date;
}

/** The latest answer, if it was given on the version that is current now. */
function currentAnswer(item: ItemRow, version: number): ClientAnswer | null {
  const latest = item.feedback[0];
  if (!latest || latest.version !== version || latest.decision === 'REJECTED') return null;
  const { id, decision, clientName, comment, createdAt } = latest;
  return { id, decision, clientName, comment, createdAt };
}

export interface ClientShareDTO {
  id: string;
  brandName: string;
  title: string;
  state: 'open' | 'expired' | 'off';
  expiresAt: Date;
  createdAt: Date;
  pieces: Array<{
    itemId: string;
    title: string;
    format: AssetKind | 'ARTICLE';
    date: string | null;
    href: string;
    visible: boolean;
    answer: ClientAnswer | null;
  }>;
}

export async function listClientShares(
  db: PrismaClient,
  actor: Actor,
  scope?: ScopeNarrowing,
  now: Date = new Date(),
): Promise<ClientShareDTO[]> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'clientShare.read', s);
  const shares = await db.clientShare.findMany({
    where: { brand: brandWhere(s) },
    include: { brand: { select: { name: true } }, items: { include: ITEM_INCLUDE } },
    orderBy: { createdAt: 'desc' },
    take: 50,
  });
  return shares.map((share) => ({
    id: share.id,
    brandName: share.brand.name,
    title: share.title,
    state: share.revokedAt ? 'off' : share.expiresAt <= now ? 'expired' : 'open',
    expiresAt: share.expiresAt,
    createdAt: share.createdAt,
    pieces: share.items
      .flatMap((item) => {
        const piece = summarize(item);
        if (!piece) return [];
        const { version, ...rest } = piece;
        return [
          {
            ...rest,
            itemId: item.id,
            href: item.assetId ? `/assets/${item.assetId}` : `/articles/${item.articleId}`,
            answer: currentAnswer(item, version),
          },
        ];
      })
      .sort(byDate),
  }));
}

export interface PieceAnswer extends ClientAnswer {
  type: 'asset' | 'article';
  pieceId: string;
  title: string;
}

/**
 * What clients last said about pieces, keyed "asset:<id>" or "article:<id>".
 * Answers about an older version are left out: that content no longer exists.
 */
export async function loadClientAnswers(
  db: PrismaClient,
  actor: Actor,
  filter: { assetIds?: string[]; articleIds?: string[] } | 'all',
  scope?: ScopeNarrowing,
): Promise<Map<string, PieceAnswer>> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'clientShare.read', s);
  const items = await db.clientShareItem.findMany({
    where: {
      feedback: { some: {} },
      share: { brand: brandWhere(s) },
      ...(filter === 'all'
        ? {}
        : {
            OR: [
              { assetId: { in: filter.assetIds ?? [] } },
              { articleId: { in: filter.articleIds ?? [] } },
            ],
          }),
    },
    include: ITEM_INCLUDE,
  });

  const answers = new Map<string, PieceAnswer>();
  for (const item of items) {
    const piece = summarize(item);
    const answer = piece ? currentAnswer(item, piece.version) : null;
    const pieceId = item.assetId ?? item.articleId;
    if (!piece || !answer || !pieceId) continue;
    const type = item.assetId ? 'asset' : 'article';
    const key = `${type}:${pieceId}`;
    const existing = answers.get(key);
    // The same piece can be on two links; the most recent word counts.
    if (!existing || existing.createdAt < answer.createdAt) {
      answers.set(key, { ...answer, type, pieceId, title: piece.title });
    }
  }
  return answers;
}

export interface ClientRequest extends PieceAnswer {
  brandId: string;
  brandName: string;
  /** The piece is also waiting for the team's own review, so it is in that list too. */
  inReview: boolean;
}

/** Change requests from clients that nobody on the team has acted on yet. */
export async function listOpenClientRequests(
  db: PrismaClient,
  actor: Actor,
  scope?: ScopeNarrowing,
): Promise<ClientRequest[]> {
  const s = resolveScope(actor, scope);
  const answers = [...(await loadClientAnswers(db, actor, 'all', s)).values()];
  const requests = answers.filter((answer) => answer.decision === 'CHANGES_REQUESTED');
  if (requests.length === 0) return [];

  const idsOf = (type: PieceAnswer['type']) =>
    requests.filter((request) => request.type === type).map((request) => request.pieceId);
  // Once the team sends a piece back it leaves these states, which is how a
  // request stops being open.
  const [assets, articles] = await Promise.all([
    db.mediaAsset.findMany({
      where: {
        id: { in: idsOf('asset') },
        ...mediaAssetWhere(s),
        status: { in: [...VISIBLE_ASSET] },
      },
      select: { id: true, brand: { select: { id: true, name: true } } },
    }),
    db.article.findMany({
      where: {
        id: { in: idsOf('article') },
        ...articleWhere(s),
        status: { in: [...VISIBLE_ARTICLE] },
      },
      select: {
        id: true,
        status: true,
        site: { select: { brand: { select: { id: true, name: true } } } },
        reviews: {
          where: { decision: 'APPROVED' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { createdAt: true },
        },
      },
    }),
  ]);
  const pieces = new Map([
    ...assets.map(
      ({ id, brand }) => [id, { brand, inReview: false, approvedAt: undefined }] as const,
    ),
    ...articles.map(
      ({ id, site, status, reviews }) =>
        [
          id,
          {
            brand: site.brand,
            inReview: status === 'PENDING_REVIEW',
            approvedAt: reviews[0]?.createdAt,
          },
        ] as const,
    ),
  ]);
  return requests
    .flatMap((request): ClientRequest[] => {
      const piece = pieces.get(request.pieceId);
      if (!piece) return [];
      const { brand, inReview, approvedAt } = piece;
      // The team saw this remark and approved the article as it was: decided.
      if (!inReview && approvedAt && approvedAt > request.createdAt) return [];
      return [{ ...request, brandId: brand.id, brandName: brand.name, inReview }];
    })
    .sort((a, b) => a.createdAt.getTime() - b.createdAt.getTime());
}

/**
 * A team member accepts a client's change request: the piece goes back through
 * the normal change-request path, signed by that team member.
 */
export async function applyClientRequest(
  db: PrismaClient,
  actor: Actor,
  assetId: string,
  scope?: ScopeNarrowing,
): Promise<Awaited<ReturnType<typeof requeueAsset>>> {
  const s = resolveScope(actor, scope);
  // Checked first, so another organisation's asset is a plain 404 rather than
  // an answer about whether its client asked for changes.
  const scoped = await assertAssetInScope(db, assetId, s);
  const tenant = { organizationId: scoped.organizationId, brandId: scoped.brandId };
  const answers = await loadClientAnswers(db, actor, { assetIds: [assetId] }, s);
  const answer = answers.get(`asset:${assetId}`);
  if (answer?.decision !== 'CHANGES_REQUESTED') {
    throw new UserFacingError('The client has no open change request for this version.');
  }
  const asset = await db.mediaAsset.findUniqueOrThrow({ where: { id: assetId } });
  authorize(actor, 'asset.requestChanges', tenant);
  if (asset.status === 'APPROVED') {
    await transitionAsset(db, asset, 'PENDING_REVIEW', actor, {
      action: 'asset.reopenedForClient',
      organizationId: tenant.organizationId,
    });
  }
  await requestAssetChanges(
    db,
    actor,
    assetId,
    `${answer.clientName} (client): ${answer.comment ?? 'Please change this.'}`,
    s,
  );
  return requeueAsset(db, actor, assetId, s);
}

// ── For the client ──────────────────────────────────────────────────────────
// Everything below is reached with nothing but a token. Return only what the
// page shows: no ids of users, sites or brands, no costs, notes or QA reports.

export interface ClientPiece {
  itemId: string;
  title: string;
  format: AssetKind | 'ARTICLE';
  date: string | null;
  version: number;
  answer: Pick<ClientAnswer, 'decision' | 'clientName' | 'comment'> | null;
  /** Null while the team is reworking the piece. */
  content:
    | null
    | {
        type: 'asset';
        language: string;
        images: string[];
        video: { mediaFileId: string; posterId: string | null; captionsId: string | null } | null;
        copy: Array<{ channel: string; title: string | null; caption: string; hashtags: string[] }>;
      }
    | {
        type: 'article';
        articleId: string;
        metaDescription: string | null;
        markdown: string;
        hasImage: boolean;
      };
}

export interface ClientShareView {
  brandName: string;
  title: string;
  pieces: ClientPiece[];
}

/** Tokens are 43 characters; refuse anything else before touching the database. */
const TokenSchema = z.string().regex(/^[\w-]{43}$/);

async function findOpenShare(db: PrismaClient, rawToken: string, now: Date) {
  const token = TokenSchema.safeParse(rawToken);
  if (!token.success) return null;
  const share = await db.clientShare.findUnique({
    where: { tokenHash: hashTokenSecret(token.data) },
    include: {
      brand: { select: { id: true, name: true, organizationId: true, status: true } },
    },
  });
  if (!share || share.revokedAt || share.expiresAt <= now || share.brand.status === 'ARCHIVED') {
    return null;
  }
  return share;
}

/** What the client sees, or null when the link is wrong, expired or turned off. */
export async function openClientShare(
  db: PrismaClient,
  token: string,
  now: Date = new Date(),
): Promise<ClientShareView | null> {
  const share = await findOpenShare(db, token, now);
  if (!share) return null;
  const items = await db.clientShareItem.findMany({
    where: { shareId: share.id },
    include: ITEM_INCLUDE,
  });
  return {
    brandName: share.brand.name,
    title: share.title,
    pieces: items.flatMap((item) => toClientPiece(item) ?? []).sort(byDate),
  };
}

function toClientPiece(item: ItemRow): ClientPiece | null {
  const piece = summarize(item);
  if (!piece) return null;
  const { visible, ...rest } = piece;
  const answer = visible ? currentAnswer(item, piece.version) : null;
  return {
    ...rest,
    itemId: item.id,
    answer: answer && {
      decision: answer.decision,
      clientName: answer.clientName,
      comment: answer.comment,
    },
    content: visible ? clientContent(item) : null,
  };
}

function clientContent(item: ItemRow): ClientPiece['content'] {
  if (item.article) {
    return {
      type: 'article',
      articleId: item.article.id,
      metaDescription: item.article.metaDescription,
      markdown: item.article.contentMarkdown ?? '',
      hasImage: item.article.imageMimeType !== null,
    };
  }
  if (!item.asset) return null;
  const { asset } = item;
  const outputs = asset.outputs.filter((output) => output.version === asset.currentVersion);
  const idOf = (role: string) =>
    outputs.find((output) => output.role === role)?.mediaFileId ?? null;
  const videoId = idOf('final_video');
  return {
    type: 'asset',
    language: asset.language,
    images: videoId
      ? []
      : outputs
          .filter((output) => output.role === 'slide' || output.role === 'cover')
          .map((output) => output.mediaFileId),
    video: videoId
      ? { mediaFileId: videoId, posterId: idOf('cover'), captionsId: idOf('subtitles_vtt') }
      : null,
    copy: Object.entries(PlatformCopySchema.parse(asset.copy)).map(([profileId, entry]) => ({
      channel: getFormatProfile(profileId)?.label ?? profileId,
      title: entry.title ?? null,
      caption: entry.caption,
      hashtags: entry.hashtags,
    })),
  };
}

/**
 * A finished file on this link. Only outputs of the current version of a piece
 * the client may see right now: a known file id is not enough.
 */
export async function getClientShareMedia(
  db: PrismaClient,
  storage: MediaStorage,
  token: string,
  mediaFileId: string,
  now: Date = new Date(),
): Promise<{ file: MediaFileDTO; body: Buffer } | null> {
  const share = await findOpenShare(db, token, now);
  if (!share) return null;
  const item = await db.clientShareItem.findFirst({
    where: {
      shareId: share.id,
      asset: { status: { in: [...VISIBLE_ASSET] }, outputs: { some: { mediaFileId } } },
    },
    select: {
      asset: {
        select: { currentVersion: true, outputs: { where: { mediaFileId } } },
      },
    },
  });
  const current = item?.asset?.outputs.some(
    (output) => output.version === item.asset?.currentVersion,
  );
  if (!current) return null;
  // The link has been checked above; the system actor only does the reading,
  // inside the link's own organisation and brand (taken from the share row,
  // never from the request).
  return getMediaFileBytes(db, storage, systemActorFor(share.brand.organizationId), mediaFileId, {
    brandId: share.brand.id,
  });
}

/** The main image of an article on this link. */
export async function getClientShareArticleImage(
  db: PrismaClient,
  token: string,
  articleId: string,
  now: Date = new Date(),
): Promise<ArticleImageFile | null> {
  const share = await findOpenShare(db, token, now);
  if (!share) return null;
  const item = await db.clientShareItem.findFirst({
    where: {
      shareId: share.id,
      articleId,
      article: { status: { in: [...VISIBLE_ARTICLE] } },
    },
    select: { id: true },
  });
  // The item check above ties the article to this link; the reader acts in the
  // link's own organisation.
  return item
    ? getArticleImageFile(db, systemActorFor(share.brand.organizationId), articleId)
    : null;
}

export const ClientFeedbackInputSchema = z
  .object({
    itemId: z.string().min(1).max(64),
    /** The version on the client's screen. */
    version: z.coerce.number().int().nonnegative(),
    decision: z.enum(['APPROVED', 'CHANGES_REQUESTED']),
    clientName: z.string().trim().min(1, 'Please enter your name.').max(80),
    comment: z.string().trim().max(2000, 'Please keep it under 2,000 characters.').default(''),
  })
  .refine((input) => input.decision === 'APPROVED' || input.comment.length > 0, {
    message: 'Please say what should change.',
  });

/**
 * Store a client's answer. This is the only thing a link can write. The ids are
 * for telling the team (see client-feedback-email.ts), never for the client.
 */
export async function submitClientFeedback(
  db: PrismaClient,
  token: string,
  rawInput: unknown,
  now: Date = new Date(),
): Promise<{ shareId: string; feedbackId: string }> {
  const input = ClientFeedbackInputSchema.parse(rawInput);
  const share = await findOpenShare(db, token, now);
  if (!share) {
    throw new UserFacingError('This link is no longer active. Please ask for a new one.');
  }
  const item = await db.clientShareItem.findFirst({
    where: { id: input.itemId, shareId: share.id },
    include: { ...ITEM_INCLUDE, _count: { select: { feedback: true } } },
  });
  const piece = item ? summarize(item) : null;
  if (!item || !piece || !piece.visible || piece.version !== input.version) {
    throw new UserFacingError('This piece has just been updated. Reload the page to see it.');
  }
  if (item._count.feedback >= MAX_ANSWERS_PER_PIECE) {
    throw new UserFacingError(
      'This piece already has many answers. Please contact the team directly.',
    );
  }

  return db.$transaction(async (tx) => {
    const saved = await tx.clientFeedback.create({
      data: {
        itemId: item.id,
        version: input.version,
        decision: input.decision,
        clientName: input.clientName,
        comment: input.comment || null,
      },
    });
    await recordAudit(tx, {
      actorType: 'client',
      action:
        input.decision === 'APPROVED' ? 'clientShare.pieceApproved' : 'clientShare.changesAsked',
      entityType: item.assetId ? 'MediaAsset' : 'Article',
      entityId: item.assetId ?? item.articleId ?? item.id,
      organizationId: share.brand.organizationId,
      brandId: share.brand.id,
      metadata: { shareId: share.id, feedbackId: saved.id, version: input.version },
    });
    return { shareId: share.id, feedbackId: saved.id };
  });
}
