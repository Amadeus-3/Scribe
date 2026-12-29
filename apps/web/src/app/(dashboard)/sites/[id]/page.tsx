import Link from 'next/link';
import { notFound } from 'next/navigation';
import clsx from 'clsx';
import { articleWhere, getSite, getStyleGuide, keywordWhere, prisma, scopeFor } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { PageHeader, StatusBadge, buttonClass } from '@/components/ui';
import { SiteArticlesTab } from '@/components/site-articles-tab';
import { SiteKeywordsTab } from '@/components/site-keywords-tab';
import { SiteSetupTab } from '@/components/site-setup-tab';

const TABS = ['keywords', 'articles', 'setup'] as const;
type Tab = (typeof TABS)[number];

export default async function SiteDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<{ tab?: string | string[] }>;
}) {
  const { id } = await params;
  const { tab: requestedTab } = await searchParams;
  const actor = await requireActor();
  const site = await getSite(prisma, actor, id);
  if (!site) notFound();

  const [guide, waitingKeywords, articleCount] = await Promise.all([
    getStyleGuide(prisma, actor, id),
    // getSite proved the site is this organisation's; the tenant filter keeps
    // these raw counts from ever reaching another tenant on their own.
    prisma.keyword.count({
      where: { ...keywordWhere(scopeFor(actor)), siteId: id, status: { not: 'DONE' } },
    }),
    prisma.article.count({ where: { ...articleWhere(scopeFor(actor)), siteId: id } }),
  ]);

  const missing = [
    site.hasCredentials ? null : 'connect the CMS',
    guide ? null : 'save a style guide',
  ].filter((step): step is string => step !== null);
  // A new site opens on what it still needs; after that, on the daily work.
  const tab: Tab =
    TABS.find((name) => name === requestedTab) ?? (missing.length > 0 ? 'setup' : 'keywords');

  const labels: Record<Tab, string> = {
    keywords: `Keywords (${waitingKeywords})`,
    articles: `Articles (${articleCount})`,
    setup: 'Setup',
  };

  return (
    <>
      <PageHeader
        eyebrow="Site"
        title={site.name}
        description={site.baseUrl}
        actions={
          <>
            <StatusBadge status={site.status} />
            <Link href="/sites" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              All sites
            </Link>
          </>
        }
      />

      <nav aria-label="Site sections" className="mb-5 flex border-b border-border">
        {TABS.map((name) => (
          <Link
            key={name}
            href={`/sites/${id}?tab=${name}`}
            aria-current={tab === name ? 'page' : undefined}
            className={clsx(
              'inline-flex min-h-11 items-center gap-2 border-b-2 px-4 text-sm font-bold no-underline transition',
              tab === name
                ? 'border-accent text-fg'
                : 'border-transparent text-muted hover:text-fg',
            )}
          >
            {labels[name]}
            {name === 'setup' && missing.length > 0 ? (
              <span
                role="img"
                aria-label="Needs attention"
                className="size-[7px] rounded-full bg-warn"
              />
            ) : null}
          </Link>
        ))}
      </nav>

      {missing.length > 0 ? (
        <p className="mb-4 rounded-xl border border-warn-line bg-warn-soft px-4 py-3 text-sm leading-6 text-fg">
          Still to do for this site: {missing.join(' and ')}.
          {tab !== 'setup' ? (
            <>
              {' '}
              <Link
                href={`/sites/${id}?tab=setup`}
                className="font-semibold text-accent hover:underline"
              >
                Open setup
              </Link>
            </>
          ) : null}
        </p>
      ) : null}

      {tab === 'keywords' ? <SiteKeywordsTab actor={actor} siteId={id} /> : null}
      {tab === 'articles' ? <SiteArticlesTab actor={actor} siteId={id} /> : null}
      {tab === 'setup' ? <SiteSetupTab actor={actor} site={site} /> : null}
    </>
  );
}
