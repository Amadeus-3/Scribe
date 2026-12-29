import type { PrismaClient } from '@prisma/client';
import { referenceBlock } from '../ai/reference-block';
import type { Actor } from '../auth/authorize';
import { getBrandKit } from '../brand/brand-kit-service';
import { defaultBrandKitSnapshot, type BrandKitSnapshot } from '../brand/schemas';
import { describeTopics, parseTopicList, resolveSiteTopics } from '../keyword-sources/site-topics';
import type { TenantScope } from '../tenancy/scope';

/** Enough to show what exists without paying for a whole archive on every call. */
const MAX_PUBLISHED = 80;
const MAX_LISTED = 40;
const MAX_BLOCK_CHARS = 5000;

/** The block that holds what the client must not say. The prompt names it too. */
export const NEVER_SAY_BLOCK = 'never say or suggest';

/** Articles nobody will see again: writing about their subject repeats nothing. */
const DROPPED_ARTICLES = ['REJECTED', 'ARCHIVED'] as const;

export interface IdeaContext {
  /** Everything known about the brand, in reference blocks. */
  reference: string;
  /** False when a campaign suggested from this alone could be anyone's. */
  knowsBrand: boolean;
}

/**
 * Collect what an agency would read before proposing a campaign. Site text, post
 * titles and earlier model answers are all somebody else's words, so everything
 * goes into reference blocks.
 */
export async function loadIdeaContext(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope: TenantScope,
): Promise<IdeaContext> {
  const site = { brandId };
  const [brand, kit, guides, posts, articles, keywords, campaigns, suggestions] = await Promise.all(
    [
      db.brand.findUniqueOrThrow({
        where: { id: brandId },
        select: { name: true, primaryUrl: true },
      }),
      getBrandKit(db, actor, brandId, scope),
      db.styleGuide.findMany({ where: { site }, orderBy: { siteId: 'asc' } }),
      db.sitePost.findMany({
        where: { site },
        orderBy: { createdAt: 'desc' },
        take: MAX_PUBLISHED,
        select: { title: true },
      }),
      db.article.findMany({
        where: { site, status: { notIn: [...DROPPED_ARTICLES] } },
        orderBy: { createdAt: 'desc' },
        take: MAX_PUBLISHED,
        select: { title: true, status: true, keyword: { select: { term: true } } },
      }),
      db.keyword.findMany({
        where: { site, status: { in: ['QUEUED', 'IN_PROGRESS'] }, article: { is: null } },
        orderBy: [{ priority: 'desc' }, { sourcedAt: 'desc' }],
        take: MAX_LISTED * 2,
        select: { term: true, status: true },
      }),
      db.campaign.findMany({
        where: { brandId },
        orderBy: { createdAt: 'desc' },
        take: 15,
        select: {
          title: true,
          assets: { where: { status: { not: 'ARCHIVED' } }, select: { title: true }, take: 8 },
        },
      }),
      db.campaignSuggestion.findMany({
        where: { brandId, status: { not: 'used' } },
        orderBy: { createdAt: 'desc' },
        take: 20,
        select: { payload: true },
      }),
    ],
  );

  const about = kit ? describeKit(kit.snapshot) : [];
  const guideText = guides.flatMap((guide) => [
    guide.businessContext ?? '',
    labelled('Audience', guide.audienceNotes),
    labelled('Tone', guide.toneNotes),
    describeTopics({ ...resolveSiteTopics(guide), excluded: [] }),
  ]);
  const limits = unique([
    ...(kit ? describeKitLimits(kit.snapshot) : []),
    ...guides.flatMap((guide) => [
      labelled('Subjects', resolveSiteTopics(guide).excluded.join('; ')),
      labelled('Phrases', parseTopicList(guide.bannedPhrases).join('; ')),
    ]),
  ]).filter(Boolean);
  const published = unique([
    ...posts.map(({ title }) => title),
    ...articles
      .filter(({ status }) => status === 'PUBLISHED')
      .map((article) => article.title ?? article.keyword.term),
  ]);
  const inProgress = unique([
    ...articles
      .filter(({ status }) => status !== 'PUBLISHED')
      .map((article) => article.title ?? article.keyword.term),
    ...keywords.filter(({ status }) => status === 'IN_PROGRESS').map(({ term }) => term),
  ]);
  const waiting = keywords.filter(({ status }) => status === 'QUEUED').map(({ term }) => term);

  const block = (label: string, lines: string[], max = MAX_LISTED) => {
    const kept = lines.filter((line) => line.trim()).slice(0, max);
    return kept.length > 0 ? referenceBlock(label, clip(kept.join('\n'))) : '';
  };
  return {
    knowsBrand: [...about, ...guideText, ...limits, ...published, ...waiting].some((line) =>
      line.trim(),
    ),
    reference: [
      block('client', [`Name: ${brand.name}`, `Website: ${brand.primaryUrl}`, ...about]),
      block('style guide', guideText),
      // Never cut short: an idea built on a forbidden claim is worse than none.
      limits.length > 0 ? referenceBlock(NEVER_SAY_BLOCK, limits.join('\n')) : '',
      block('already published', published, MAX_PUBLISHED),
      block('being written now', inProgress),
      block('search topics waiting for an article', waiting),
      block(
        'past campaigns',
        campaigns.map(({ title, assets }) =>
          [title, ...new Set(assets.map((asset) => asset.title))].join(' / '),
        ),
      ),
      block('already suggested to the client', suggestions.flatMap(suggestedTitle)),
    ]
      .filter(Boolean)
      .join('\n\n'),
  };
}

/** What a person or the website put in the kit. Untouched defaults say nothing true. */
function describeKit({ context, voice }: BrandKitSnapshot): string[] {
  const defaults = defaultBrandKitSnapshot().voice;
  const own = (key: 'tone' | 'audience') => (voice[key] === defaults[key] ? '' : voice[key]);
  return [
    context.summary,
    ...context.offerings.map(({ name, description }) => `Offers: ${name}. ${description}`),
    ...context.audiences.map(({ segment, needs, objections }) =>
      [
        `Audience: ${segment}`,
        labelled('needs', needs.join('; ')),
        labelled('objections', objections.join('; ')),
      ]
        .filter(Boolean)
        .join('. '),
    ),
    labelled('Speaks to', own('audience')),
    labelled('Tone', own('tone')),
    labelled('Markets', context.markets.join('; ')),
    ...context.differentiators.map((text) => `Different because: ${text}`),
    ...context.proofPoints.map(({ claim }) => `Proven claim: ${claim}`),
  ].filter(Boolean);
}

function describeKitLimits({ context, voice }: BrandKitSnapshot): string[] {
  return [
    labelled('Claims', context.restrictedClaims.join('; ')),
    labelled('Phrases', [...voice.bannedPhrases, ...context.terminology.avoid].join('; ')),
  ];
}

function suggestedTitle({ payload }: { payload: unknown }): string[] {
  const title =
    typeof payload === 'object' && payload !== null && 'title' in payload ? payload.title : null;
  return typeof title === 'string' ? [title] : [];
}

const labelled = (label: string, text: string | null | undefined) =>
  text?.trim() ? `${label}: ${text.trim()}` : '';

const clip = (text: string) =>
  text.length > MAX_BLOCK_CHARS ? `${text.slice(0, MAX_BLOCK_CHARS)}…` : text;

const unique = (titles: string[]) => [...new Set(titles)];
