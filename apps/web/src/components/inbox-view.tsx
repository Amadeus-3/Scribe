'use client';

import { useMemo, useState } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { EmptyState, buttonClass } from '@/components/ui';
import { STUDIO_ENABLED } from '@/lib/features';

export interface InboxArticleItem {
  id: string;
  title: string;
  siteId: string;
  siteLabel: string;
  wordCount: number | null;
  waitingLabel: string;
  status: string;
  changeNote: string | null;
  seoScore: number | null;
  flagCount: number;
  costUsd: number;
}

export interface InboxAssetItem {
  id: string;
  title: string;
  kind: string;
  brandName: string;
  aspectRatio: string;
  waitingLabel: string;
  flagCount: number;
  overallQa: string | null;
  costUsd: number;
}

const PAGE_SIZE = 8;

export function InboxView({
  articles,
  assets,
  sites,
  initialTab = 'articles',
  initialAssetKind = 'all',
  brandName,
}: {
  articles: InboxArticleItem[];
  assets: InboxAssetItem[];
  sites: Array<{ id: string; label: string }>;
  initialTab?: 'articles' | 'media';
  initialAssetKind?: string;
  brandName?: string;
}) {
  const [tab, setTab] = useState<'articles' | 'media'>(initialTab);
  const [siteFilter, setSiteFilter] = useState<string>('all');
  const [onlyFlagged, setOnlyFlagged] = useState(false);
  const [assetKind, setAssetKind] = useState<string>(initialAssetKind);
  const [articleLimit, setArticleLimit] = useState(PAGE_SIZE);
  const [assetLimit, setAssetLimit] = useState(PAGE_SIZE);

  const totalWaiting = articles.length + assets.length;
  // Anything waiting must stay reachable, even while the studio is hidden.
  const showTabs = STUDIO_ENABLED || assets.length > 0;

  const filteredArticles = useMemo(() => {
    return articles.filter((a) => {
      if (siteFilter !== 'all' && a.siteId !== siteFilter) return false;
      if (onlyFlagged && a.flagCount === 0) return false;
      return true;
    });
  }, [articles, siteFilter, onlyFlagged]);

  const filteredAssets = useMemo(() => {
    return assets.filter((a) => {
      if (assetKind !== 'all' && a.kind !== assetKind) return false;
      if (onlyFlagged && a.flagCount === 0) return false;
      return true;
    });
  }, [assets, assetKind, onlyFlagged]);

  const visibleArticles = filteredArticles.slice(0, articleLimit);
  const visibleAssets = filteredAssets.slice(0, assetLimit);

  const chipClass = (active: boolean) =>
    clsx(
      'inline-flex min-h-11 cursor-pointer items-center rounded-full border px-3.5 text-[13px] font-semibold transition',
      active
        ? 'border-accent bg-accent/10 text-accent'
        : 'border-border-field bg-transparent text-fg-soft hover:border-caption hover:text-fg',
    );

  return (
    <div className="flex max-w-[1120px] flex-col gap-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="font-mono text-[11px] uppercase tracking-[0.08em] text-warn">
            {totalWaiting} waiting on you{brandName ? ` · ${brandName}` : ''}
          </div>
          <h1 className="mt-2 text-[clamp(28px,3vw,36px)] font-extrabold leading-[1.08] tracking-[-0.04em] text-fg">
            Review inbox
          </h1>
          <p className="mt-2 text-[15px] text-muted">
            Oldest first. Nothing here is live until you sign it.
          </p>
        </div>

        {showTabs ? (
          <div role="tablist" aria-label="Item type" className="flex border-b border-border">
            <button
              type="button"
              role="tab"
              id="tab-articles"
              aria-controls="panel-articles"
              aria-selected={tab === 'articles'}
              onClick={() => setTab('articles')}
              className={clsx(
                'min-h-11 cursor-pointer border-b-2 bg-transparent px-4 text-sm font-bold transition',
                tab === 'articles'
                  ? 'border-paper text-fg'
                  : 'border-transparent text-muted hover:text-fg',
              )}
            >
              Articles <span className="ml-1 font-mono text-warn">{articles.length}</span>
            </button>
            <button
              type="button"
              role="tab"
              id="tab-media"
              aria-controls="panel-media"
              aria-selected={tab === 'media'}
              onClick={() => setTab('media')}
              className={clsx(
                'min-h-11 cursor-pointer border-b-2 bg-transparent px-4 text-sm font-bold transition',
                tab === 'media'
                  ? 'border-paper text-fg'
                  : 'border-transparent text-muted hover:text-fg',
              )}
            >
              Media assets <span className="ml-1 font-mono text-warn">{assets.length}</span>
            </button>
          </div>
        ) : null}
      </div>

      {tab === 'articles' ? (
        <>
          <div role="group" aria-label="Article filters" className="flex flex-wrap gap-2">
            <button
              type="button"
              aria-pressed={siteFilter === 'all'}
              onClick={() => setSiteFilter('all')}
              className={chipClass(siteFilter === 'all')}
            >
              All sites
            </button>
            {sites.map((s) => (
              <button
                key={s.id}
                type="button"
                aria-pressed={siteFilter === s.id}
                onClick={() => setSiteFilter(s.id)}
                className={chipClass(siteFilter === s.id)}
              >
                {s.label}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={onlyFlagged}
              onClick={() => setOnlyFlagged((prev) => !prev)}
              className={chipClass(onlyFlagged)}
            >
              Has QA flags
            </button>
          </div>

          <div
            role={showTabs ? 'tabpanel' : undefined}
            id="panel-articles"
            aria-labelledby={showTabs ? 'tab-articles' : undefined}
            className="flex flex-col gap-3"
          >
            {articles.length === 0 ? (
              <EmptyState
                title={assets.length > 0 ? 'No articles waiting' : 'Inbox zero'}
                description="Every draft has a decision. Autopilot drops the next one here when it finishes QA."
                action={
                  <Link href="/sites" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
                    Generate a draft
                  </Link>
                }
              />
            ) : visibleArticles.length === 0 ? (
              <div className="rounded-[4px] border border-dashed border-border-field p-7 text-center text-sm text-muted">
                No drafts match these filters.
              </div>
            ) : (
              <ol className="grid gap-2.5">
                {visibleArticles.map((r, i) => (
                  <li
                    key={r.id}
                    className="row-card flex flex-wrap items-center gap-x-[18px] gap-y-3.5 rounded-[4px] border border-border bg-panel px-[18px] py-4 transition hover:border-border-field hover:bg-panel-2/40"
                  >
                    <span className="w-6 font-mono text-xs text-caption">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0 flex-[1_1_300px]">
                      <Link
                        href={`/articles/${r.id}`}
                        className="row-link text-base font-bold text-fg no-underline"
                      >
                        {r.title}
                      </Link>
                      <div className="mt-1 font-mono text-[11px] text-muted">
                        {r.siteLabel}
                        {r.wordCount ? ` · ${r.wordCount.toLocaleString()} w` : ''}
                        {` · waiting ${r.waitingLabel}`}
                        {r.status === 'CHANGES_REQUESTED'
                          ? r.changeNote
                            ? ` · changes requested: ${r.changeNote}`
                            : ' · changes requested'
                          : ''}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-[18px] font-mono text-xs text-muted">
                      <span>{r.seoScore !== null ? `SEO ${r.seoScore}` : 'SEO —'}</span>
                      <span className={r.flagCount > 0 ? 'text-warn' : 'text-accent'}>
                        {r.flagCount} {r.flagCount === 1 ? 'flag' : 'flags'}
                      </span>
                      <span>${r.costUsd.toFixed(2)}</span>
                    </div>
                    <span
                      aria-hidden="true"
                      className="inline-flex h-11 items-center rounded-[4px] border border-border-field bg-panel-2 px-4 text-[13px] font-semibold text-fg"
                    >
                      Review
                    </span>
                  </li>
                ))}
              </ol>
            )}

            {filteredArticles.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-dashed border-border pt-2.5 font-mono text-xs text-muted">
                <span>
                  Showing {visibleArticles.length} of {filteredArticles.length}
                </span>
                {visibleArticles.length < filteredArticles.length ? (
                  <button
                    type="button"
                    onClick={() => setArticleLimit((prev) => prev + PAGE_SIZE)}
                    className={buttonClass({
                      variant: 'secondary',
                      size: 'sm',
                      className: 'bg-transparent',
                    })}
                  >
                    Load {Math.min(PAGE_SIZE, filteredArticles.length - visibleArticles.length)}{' '}
                    more
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div role="group" aria-label="Media asset filters" className="flex flex-wrap gap-2">
            {['all', 'POST', 'CAROUSEL', 'STORY', 'SLIDES', 'REEL'].map((k) => (
              <button
                key={k}
                type="button"
                aria-pressed={assetKind === k}
                onClick={() => setAssetKind(k)}
                className={chipClass(assetKind === k)}
              >
                {k === 'all' ? 'All formats' : k.toLowerCase()}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={onlyFlagged}
              onClick={() => setOnlyFlagged((prev) => !prev)}
              className={chipClass(onlyFlagged)}
            >
              Has QA flags
            </button>
          </div>

          <div
            role="tabpanel"
            id="panel-media"
            aria-labelledby="tab-media"
            className="flex flex-col gap-3"
          >
            {assets.length === 0 ? (
              <EmptyState
                title="No media assets waiting"
                description="Create a post, a carousel or a reel, or start a campaign that makes several."
                action={
                  <Link
                    href="/campaigns"
                    className={buttonClass({ variant: 'secondary', size: 'sm' })}
                  >
                    Open campaigns
                  </Link>
                }
              />
            ) : visibleAssets.length === 0 ? (
              <div className="rounded-[4px] border border-dashed border-border-field p-7 text-center text-sm text-muted">
                No media assets match these filters.
              </div>
            ) : (
              <ol className="grid gap-2.5">
                {visibleAssets.map((r, i) => (
                  <li
                    key={r.id}
                    className="row-card flex flex-wrap items-center gap-x-[18px] gap-y-3.5 rounded-[4px] border border-border bg-panel px-[18px] py-4 transition hover:border-border-field hover:bg-panel-2/40"
                  >
                    <span className="w-6 font-mono text-xs text-caption">
                      {String(i + 1).padStart(2, '0')}
                    </span>
                    <div className="min-w-0 flex-[1_1_300px]">
                      <Link
                        href={`/assets/${r.id}`}
                        className="row-link text-base font-bold text-fg no-underline"
                      >
                        {r.title}
                      </Link>
                      <div className="mt-1 font-mono text-[11px] text-muted">
                        {r.kind.toLowerCase()} · {r.brandName} · waiting {r.waitingLabel}
                      </div>
                    </div>
                    <div className="flex flex-wrap gap-[18px] font-mono text-xs text-muted">
                      <span>{r.aspectRatio}</span>
                      <span className={r.flagCount > 0 ? 'text-warn' : 'text-accent'}>
                        {r.flagCount > 0
                          ? `${r.flagCount} ${r.flagCount === 1 ? 'flag' : 'flags'}`
                          : r.overallQa === 'pass'
                            ? 'brand check ok'
                            : '0 flags'}
                      </span>
                      <span>${r.costUsd.toFixed(2)}</span>
                    </div>
                    <span
                      aria-hidden="true"
                      className="inline-flex h-11 items-center rounded-[4px] border border-border-field bg-panel-2 px-4 text-[13px] font-semibold text-fg"
                    >
                      Review
                    </span>
                  </li>
                ))}
              </ol>
            )}

            {filteredAssets.length > 0 ? (
              <div className="flex flex-wrap items-center justify-between gap-2.5 border-t border-dashed border-border pt-2.5 font-mono text-xs text-muted">
                <span>
                  Showing {visibleAssets.length} of {filteredAssets.length}
                </span>
                {visibleAssets.length < filteredAssets.length ? (
                  <button
                    type="button"
                    onClick={() => setAssetLimit((prev) => prev + PAGE_SIZE)}
                    className={buttonClass({
                      variant: 'secondary',
                      size: 'sm',
                      className: 'bg-transparent',
                    })}
                  >
                    Load {Math.min(PAGE_SIZE, filteredAssets.length - visibleAssets.length)} more
                  </button>
                ) : null}
              </div>
            ) : null}
          </div>
        </>
      )}
    </div>
  );
}
