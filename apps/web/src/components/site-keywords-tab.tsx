import { can, listKeywords, prisma, type Actor, type Keyword } from '@scribe/core';
import { ActionForm } from '@/components/action-form';
import { GenerateKeywordButton } from '@/components/generate-keyword-button';
import {
  Badge,
  Card,
  Disclosure,
  EmptyState,
  Field,
  StatusBadge,
  buttonClass,
  inputClass,
} from '@/components/ui';
import {
  addKeywordsAction,
  deleteKeywordAction,
  discoverKeywordsAction,
  generateFromKeywordAction,
  requeueKeywordAction,
} from '@/server/actions';

/** The article ideas for a site: what is waiting first, what is written folded away. */
export async function SiteKeywordsTab({ actor, siteId }: { actor: Actor; siteId: string }) {
  const keywords = await listKeywords(prisma, actor, siteId);
  const canAdd = can(actor.role, 'keyword.create');
  const canGenerate = can(actor.role, 'article.create');
  const canDelete = can(actor.role, 'keyword.delete');
  const waiting = keywords.filter((keyword) => keyword.status !== 'DONE');
  const written = keywords.filter((keyword) => keyword.status === 'DONE');

  const row = (keyword: Keyword) => (
    <li
      key={keyword.id}
      className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 border-t border-border py-2.5 text-sm first:border-t-0"
    >
      <div className="min-w-0 flex-[1_1_240px]">
        <div className="break-words text-fg">{keyword.term}</div>
        {keyword.status !== 'QUEUED' || keyword.source || keyword.discoveryScore !== null ? (
          <div className="mt-1 flex flex-wrap items-center gap-1.5">
            {keyword.status !== 'QUEUED' ? <StatusBadge status={keyword.status} /> : null}
            {keyword.source && keyword.source !== 'manual_seed' ? (
              <Badge tone="default">{keyword.source.replaceAll('_', ' ')}</Badge>
            ) : null}
            {typeof keyword.discoveryScore === 'number' ? (
              <Badge tone="muted">{Math.round(keyword.discoveryScore * 100)}</Badge>
            ) : null}
          </div>
        ) : null}
      </div>
      <div className="flex flex-wrap items-center gap-1.5">
        {canGenerate && keyword.status === 'QUEUED' ? (
          <GenerateKeywordButton
            action={generateFromKeywordAction}
            siteId={siteId}
            keyword={keyword.term}
          />
        ) : null}
        {canAdd && keyword.status === 'SKIPPED' ? (
          <form action={requeueKeywordAction}>
            <input type="hidden" name="id" value={keyword.id} />
            <input type="hidden" name="siteId" value={siteId} />
            <button className={buttonClass({ variant: 'secondary', size: 'sm' })}>Requeue</button>
          </form>
        ) : null}
        {canDelete ? (
          <form action={deleteKeywordAction}>
            <input type="hidden" name="id" value={keyword.id} />
            <input type="hidden" name="siteId" value={siteId} />
            <button
              aria-label={`Remove ${keyword.term}`}
              className={buttonClass({ variant: 'ghost', size: 'sm' })}
            >
              Remove
            </button>
          </form>
        ) : null}
      </div>
    </li>
  );

  return (
    <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_340px]">
      <div className="grid min-w-0 gap-4">
        <Card title={`Waiting to be written (${waiting.length})`}>
          {waiting.length === 0 ? (
            <EmptyState
              title="No keywords waiting"
              description="Add a few ideas. Each keyword becomes one article."
            />
          ) : (
            <ul>{waiting.map(row)}</ul>
          )}
        </Card>
        {written.length > 0 ? (
          <Disclosure summary="Already written" hint={String(written.length)}>
            <ul>{written.map(row)}</ul>
          </Disclosure>
        ) : null}
      </div>

      {canAdd ? (
        <Card title="Add keywords" className="max-lg:order-first">
          <ActionForm action={addKeywordsAction} submitLabel="Add keywords">
            <input type="hidden" name="siteId" value={siteId} />
            <Field label="Keywords" name="terms" hint="One per line. Duplicates are skipped.">
              <textarea id="terms" name="terms" rows={4} required className={inputClass} />
            </Field>
          </ActionForm>
          <ActionForm
            action={discoverKeywordsAction}
            submitLabel="Find trending topics"
            pendingLabel="Searching…"
            submitVariant="secondary"
            className="mt-4 border-t border-border pt-4"
          >
            <input type="hidden" name="siteId" value={siteId} />
            <p className="text-xs leading-5 text-muted">
              Adds ideas from Search Console, Google Trends and AI web search. Needs topics in the
              style guide and keys in Settings.
            </p>
          </ActionForm>
        </Card>
      ) : null}
    </div>
  );
}
