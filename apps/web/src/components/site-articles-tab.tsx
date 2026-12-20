import Link from 'next/link';
import {
  articleWhere,
  authorize,
  can,
  parseSeoReport,
  prisma,
  scopeFor,
  type Actor,
} from '@scribe/core';
import { ActionForm } from '@/components/action-form';
import { Card, EmptyState, Field, StatusBadge, inputClass } from '@/components/ui';
import { generateArticleDraftAction } from '@/server/actions';

/** A site's drafts and published articles, plus a form to write a new one. */
export async function SiteArticlesTab({ actor, siteId }: { actor: Actor; siteId: string }) {
  authorize(actor, 'article.read');
  // Only what the list shows: full rows carry multi-megabyte inline images.
  // The tenant filter makes a site id from another organisation list nothing.
  const articles = await prisma.article.findMany({
    where: { ...articleWhere(scopeFor(actor)), siteId },
    orderBy: { createdAt: 'desc' },
    select: { id: true, title: true, status: true, createdAt: true, qaReport: true },
  });

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <Card title={`Articles (${articles.length})`}>
        {articles.length === 0 ? (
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
            pendingLabel="Writing the draft…"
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
