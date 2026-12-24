import Link from 'next/link';
import {
  articleWhere,
  authorize,
  can,
  keywordWhere,
  parseSeoReport,
  prisma,
  scopeFor,
  STUCK_CLAIM_MINUTES,
  type Actor,
} from '@scribe/core';
import { ActionForm } from '@/components/action-form';
import { AutoRefresh } from '@/components/auto-refresh';
import { Card, EmptyState, Field, StatusBadge, inputClass } from '@/components/ui';
import { generateArticleDraftAction } from '@/server/actions';

/** A site's drafts and published articles, plus a form to write a new one. */
export async function SiteArticlesTab({ actor, siteId }: { actor: Actor; siteId: string }) {
  authorize(actor, 'article.read');
  // Only what the list shows: full rows carry multi-megabyte inline images.
  // The tenant filter makes a site id from another organisation list nothing.
  const [articles, beingWritten] = await Promise.all([
    prisma.article.findMany({
      where: { ...articleWhere(scopeFor(actor)), siteId },
      orderBy: { createdAt: 'desc' },
      select: { id: true, title: true, status: true, createdAt: true, qaReport: true },
    }),
    prisma.keyword.findMany({
      where: {
        ...keywordWhere(scopeFor(actor)),
        siteId,
        status: 'IN_PROGRESS',
        // Older ones are stuck; the Keywords tab offers to restart them.
        claimedAt: { gte: new Date(Date.now() - STUCK_CLAIM_MINUTES * 60_000) },
      },
      orderBy: { claimedAt: 'desc' },
      select: { id: true, term: true },
    }),
  ]);

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card title={`Articles (${articles.length})`}>
        {beingWritten.length > 0 ? (
          <>
            <AutoRefresh />
            <ul role="status" className="mb-2">
              {beingWritten.map((keyword) => (
                <li key={keyword.id} className="border-b border-border py-3 text-sm">
                  <div className="break-words font-bold text-fg">{keyword.term}</div>
                  <div className="mt-0.5 text-xs text-muted">
                    Being written. This takes a few minutes.
                  </div>
                </li>
              ))}
            </ul>
          </>
        ) : null}
        {articles.length === 0 && beingWritten.length === 0 ? (
          <EmptyState
            title="No articles yet"
            description="Generate one from a keyword, or type your own topic."
          />
        ) : (
          <ul>
            {articles.map((article) => {
              const seo = parseSeoReport(article.qaReport);
              return (
                <li
                  key={article.id}
                  className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border py-3 text-sm first:border-t-0"
                >
                  <div className="min-w-0 flex-[1_1_240px]">
                    <Link
                      href={`/articles/${article.id}`}
                      className="font-bold text-fg hover:text-accent"
                    >
                      {article.title ?? 'Untitled article'}
                    </Link>
                    <div className="mt-0.5 font-mono text-[11px] text-muted">
                      {article.createdAt.toISOString().slice(0, 10)}
                      {seo ? ` · SEO ${seo.score}` : ''}
                    </div>
                  </div>
                  <StatusBadge status={article.status} />
                </li>
              );
            })}
          </ul>
        )}
      </Card>

      {can(actor.role, 'article.create') ? (
        <Card title="Write a new article" className="max-lg:order-first">
          <ActionForm
            action={generateArticleDraftAction}
            submitLabel="Generate draft"
            pendingLabel="Starting…"
          >
            <input type="hidden" name="siteId" value={siteId} />
            <Field label="Keyword" name="keyword">
              <input
                id="keyword"
                name="keyword"
                required
                className={inputClass}
                placeholder="how to build wealth in your 30s"
              />
            </Field>
            <Field label="Instructions" name="instructions" hint="Optional">
              <textarea
                id="instructions"
                name="instructions"
                rows={3}
                className={inputClass}
                placeholder="Angle, examples to include, things to avoid..."
              />
            </Field>
          </ActionForm>
        </Card>
      ) : null}
    </div>
  );
}
