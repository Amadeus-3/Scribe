import Link from 'next/link';
import { articleWhere, authorize, parseSeoReport, prisma } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { Card, EmptyState, PageHeader, Stat, StatusBadge, buttonClass } from '@/components/ui';

function siteHost(baseUrl: string, fallback: string): string {
  try {
    return new URL(baseUrl).host || fallback;
  } catch {
    return fallback;
  }
}

export default async function ArticlesPage() {
  const actor = await requireActor();
  authorize(actor, 'article.read');
  const { activeBrand, scope } = await getActiveBrandContext(actor);

  const articles = await prisma.article.findMany({
    where: articleWhere(scope),
    orderBy: { createdAt: 'desc' },
    select: {
      id: true,
      title: true,
      slug: true,
      status: true,
      qaReport: true,
      costUsd: true,
      wordCount: true,
      updatedAt: true,
      site: { select: { name: true, baseUrl: true } },
    },
  });

  const pending = articles.filter(
    (a) => a.status === 'PENDING_REVIEW' || a.status === 'CHANGES_REQUESTED',
  ).length;
  const approved = articles.filter((a) => a.status === 'APPROVED').length;
  const published = articles.filter((a) => a.status === 'PUBLISHED').length;
  const failed = articles.filter(
    (a) => a.status === 'PUBLISH_FAILED' || a.status === 'QA_FAILED',
  ).length;

  return (
    <>
      <PageHeader
        eyebrow="Content"
        lead="Your"
        title="articles"
        description={
          activeBrand
            ? `Review drafts for ${activeBrand.name}, approve, and send to the configured CMS.`
            : 'Review generated drafts, inspect SEO scores, approve, and send to your CMS.'
        }
        actions={
          <Link href="/sites" className={buttonClass({ variant: 'primary' })}>
            Generate draft
          </Link>
        }
      />

      <div className="studio-stats mb-6">
        <Stat
          icon="inbox"
          label="Needs review"
          value={pending}
          valueTone={pending > 0 ? 'warn' : 'default'}
          description="Edit, approve, or request changes"
        />
        <Stat
          icon="approved"
          label="Approved"
          value={approved}
          description="Signed and queued for CMS"
        />
        <Stat icon="published" label="Published" value={published} description="Sent to your CMS" />
        <Stat
          icon="failed"
          label="Failed"
          value={failed}
          valueTone={failed > 0 ? 'danger' : 'default'}
          description="Open and retry after fixing config"
        />
      </div>

      <Card
        title="Article queue"
        description="Newest articles first. Open any row to review the draft and approval panel."
        padded={false}
      >
        {articles.length === 0 ? (
          <div className="p-5">
            <EmptyState
              title="No generated articles yet"
              description="Open a configured site, enter a keyword, and generate your first draft."
              action={
                <Link href="/sites" className={buttonClass({ variant: 'secondary' })}>
                  Open sites
                </Link>
              }
            />
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left font-mono text-[11px] uppercase tracking-[0.06em] text-muted">
                  <th scope="col" className="px-5 py-3 font-medium">
                    Article
                  </th>
                  <th scope="col" className="px-3 py-3 font-medium">
                    Site
                  </th>
                  <th scope="col" className="px-3 py-3 font-medium">
                    SEO
                  </th>
                  <th scope="col" className="px-3 py-3 font-medium">
                    Cost
                  </th>
                  <th scope="col" className="px-5 py-3 font-medium">
                    State
                  </th>
                </tr>
              </thead>
              <tbody>
                {articles.map((article) => {
                  const seo = parseSeoReport(article.qaReport);
                  const cost = Number(article.costUsd ?? 0);
                  const host = siteHost(article.site.baseUrl, article.site.name);
                  return (
                    <tr key={article.id} className="border-t border-panel-2 hover:bg-panel-2/35">
                      <td className="px-5 py-3.5">
                        <Link
                          href={`/articles/${article.id}`}
                          className="font-bold text-fg no-underline hover:text-accent"
                        >
                          {article.title ?? 'Untitled article'}
                        </Link>
                        <div className="mt-0.5 font-mono text-[11px] text-muted">
                          {article.slug ? `/${article.slug}` : 'no slug'}
                          {article.wordCount ? ` · ${article.wordCount.toLocaleString()} w` : ''}
                        </div>
                      </td>
                      <td className="px-3 py-3.5 text-muted">{host}</td>
                      <td className="px-3 py-3.5 font-mono text-fg">{seo ? seo.score : '—'}</td>
                      <td className="px-3 py-3.5 font-mono text-fg">${cost.toFixed(2)}</td>
                      <td className="px-5 py-3.5">
                        <StatusBadge status={article.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </>
  );
}
