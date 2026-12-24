import {
  articleWhere,
  authorize,
  getArticlePublishStatus,
  listOpenClientRequests,
  mediaAssetWhere,
  openReviewFlags,
  parseSeoReport,
  prisma,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { InboxView, type InboxArticleItem, type InboxAssetItem } from '@/components/inbox-view';
import { ClientRequests } from '@/components/client-requests';
import { SendStatus } from '@/components/send-status';

function formatWaitingDuration(from: Date): string {
  const diffMs = Math.max(0, Date.now() - from.getTime());
  const hours = Math.floor(diffMs / 3600000);
  if (hours < 1) {
    const mins = Math.max(1, Math.floor(diffMs / 60000));
    return `${mins} m`;
  }
  if (hours < 24) return `${hours} h`;
  const days = Math.floor(hours / 24);
  return days === 1 ? '1 day' : `${days} days`;
}

function siteHost(baseUrl: string, fallback: string): string {
  try {
    return new URL(baseUrl).host || fallback;
  } catch {
    return fallback;
  }
}

export default async function UnifiedInboxPage({
  searchParams,
}: {
  searchParams: Promise<{ kind?: string; signed?: string | string[] }>;
}) {
  const { kind, signed } = await searchParams;
  const actor = await requireActor();
  authorize(actor, 'article.read');
  const { activeBrand, scope } = await getActiveBrandContext(actor);

  const [clientRequests, signedSendStatus, rawArticles, rawAssets] = await Promise.all([
    listOpenClientRequests(prisma, actor, scope),
    typeof signed === 'string' ? getArticlePublishStatus(prisma, actor, signed) : null,
    prisma.article.findMany({
      where: {
        ...articleWhere(scope),
        status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        title: true,
        status: true,
        wordCount: true,
        qaReport: true,
        costUsd: true,
        createdAt: true,
        site: { select: { id: true, name: true, baseUrl: true } },
        reviews: {
          where: { decision: 'CHANGES_REQUESTED' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: { reason: true },
        },
      },
    }),
    prisma.mediaAsset.findMany({
      where: {
        ...mediaAssetWhere(scope),
        status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] },
      },
      orderBy: { createdAt: 'asc' },
      select: {
        id: true,
        title: true,
        kind: true,
        aspectRatio: true,
        qaReport: true,
        costUsd: true,
        createdAt: true,
        brand: { select: { name: true } },
      },
    }),
  ]);

  const siteMap = new Map<string, string>();
  const articles: InboxArticleItem[] = rawArticles.map((art) => {
    const label = siteHost(art.site.baseUrl, art.site.name);
    siteMap.set(art.site.id, label);
    const seo = parseSeoReport(art.qaReport);
    return {
      id: art.id,
      title: art.title ?? 'Untitled article',
      siteId: art.site.id,
      siteLabel: label,
      wordCount: art.wordCount,
      waitingLabel: formatWaitingDuration(art.createdAt),
      status: art.status,
      changeNote: art.reviews[0]?.reason ?? null,
      seoScore: seo ? seo.score : null,
      flagCount: seo ? openReviewFlags(seo).length : 0,
      costUsd: Number(art.costUsd ?? 0),
    };
  });

  const assets: InboxAssetItem[] = rawAssets.map((asset) => {
    const qa =
      asset.qaReport && typeof asset.qaReport === 'object'
        ? (asset.qaReport as { overall?: unknown; issues?: unknown })
        : null;
    const issues = Array.isArray(qa?.issues) ? qa.issues : [];
    const overall = typeof qa?.overall === 'string' ? qa.overall : null;
    return {
      id: asset.id,
      title: asset.title,
      kind: asset.kind,
      brandName: asset.brand.name,
      aspectRatio: asset.aspectRatio,
      waitingLabel: formatWaitingDuration(asset.createdAt),
      flagCount: issues.length,
      overallQa: overall,
      costUsd: Number(asset.costUsd ?? 0),
    };
  });

  const sites = Array.from(siteMap.entries()).map(([id, label]) => ({ id, label }));
  const isMediaInitial = kind !== undefined && kind !== 'all' && kind !== 'ARTICLE';

  return (
    <>
      {signedSendStatus?.phase ? (
        <div className="mb-5 max-w-[1120px]">
          <SendStatus key={signedSendStatus.articleId} initial={signedSendStatus} />
        </div>
      ) : null}
      <ClientRequests requests={clientRequests} />
      <InboxView
        articles={articles}
        assets={assets}
        sites={sites}
        initialTab={isMediaInitial ? 'media' : 'articles'}
        initialAssetKind={isMediaInitial && kind ? kind : 'all'}
        brandName={activeBrand?.name}
      />
    </>
  );
}
