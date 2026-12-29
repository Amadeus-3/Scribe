'use client';

import { Suspense, useActionState, useEffect, useRef, useState, type FormEvent } from 'react';
import clsx from 'clsx';
import type { SiteTaxonomyDTO } from '@scribe/core';
import type { FormState } from '@/server/form-state';
import { submitKeepingInput } from '@/lib/submit-keeping-input';
import { inputClass } from '@/components/ui';
import { CropMarks, CrossMark } from '@/components/brand';
import { ArticleReader } from '@/components/article-reader';
import { TaxonomyPicker } from '@/components/taxonomy-fields';

const initial: FormState = { ok: false };

/** What the Read view shows. Tracks the form so unsaved edits are visible there. */
interface DraftView {
  title: string;
  slug: string;
  metaDescription: string;
  contentMarkdown: string;
  categorySlug: string;
  tagSlugs: string[];
}

/**
 * The draft under review. Opens on the finished article, because reviewing is
 * reading; Edit reveals every field. The fields stay in the form either way, so
 * the header's Save edits and Approve buttons always submit what is on screen.
 */
export function ArticleReviewEditor({
  articleId,
  formId = 'article-editor-form',
  canEdit,
  currentVersion,
  initialTitle,
  initialSlug,
  initialMetaDescription,
  initialImagePrompt,
  initialMarkdown,
  taxonomy,
  categorySlug,
  tagSlugs,
  heroImageSrc,
  wordCount,
  action,
}: {
  articleId: string;
  formId?: string;
  canEdit: boolean;
  currentVersion: number;
  initialTitle: string;
  initialSlug: string;
  initialMetaDescription: string;
  initialImagePrompt: string;
  initialMarkdown: string;
  /** The CMS's categories and tags, still loading. Null when the site has none. */
  taxonomy: Promise<SiteTaxonomyDTO | null> | null;
  categorySlug: string | null;
  tagSlugs: string[];
  heroImageSrc: string | null;
  wordCount: number | null;
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
}) {
  const [state, formAction] = useActionState(action, initial);
  const [view, setView] = useState<'read' | 'edit'>('read');
  const [dirty, setDirty] = useState(false);
  // Every save re-renders the page with a fresh request to the CMS. Keeping the
  // first one means a slow CMS cannot hold up "Article saved".
  const [cmsLists] = useState(taxonomy);
  const [draft, setDraft] = useState<DraftView>({
    title: initialTitle,
    slug: initialSlug,
    metaDescription: initialMetaDescription,
    contentMarkdown: initialMarkdown,
    categorySlug: categorySlug ?? '',
    tagSlugs,
  });
  // The version the on-screen text is based on. It stays put while there are
  // unsaved edits, so approving over someone else's newer version is refused.
  const [baseVersion, setBaseVersion] = useState(currentVersion);

  const form = useRef<HTMLFormElement>(null);

  useEffect(() => {
    if (state.ok) {
      setDirty(false);
      // A field someone typed in ignores later changes to its saved value. Reset
      // it now that they are the same, or the text of a later regeneration would
      // show in Read while Approve still signs the old text.
      form.current?.reset();
    }
  }, [state]);

  useEffect(() => {
    if (dirty) return;
    setBaseVersion(currentVersion);
    setDraft({
      title: initialTitle,
      slug: initialSlug,
      metaDescription: initialMetaDescription,
      contentMarkdown: initialMarkdown,
      categorySlug: categorySlug ?? '',
      tagSlugs,
    });
  }, [
    dirty,
    currentVersion,
    initialTitle,
    initialSlug,
    initialMetaDescription,
    initialMarkdown,
    categorySlug,
    tagSlugs,
  ]);

  useEffect(() => {
    const dot = document.getElementById('editor-dirty-dot');
    if (dot) {
      dot.dataset.dirty = dirty ? 'true' : 'false';
      dot.classList.toggle('hidden', !dirty);
    }
  }, [dirty]);

  const onFormChange = (event: FormEvent<HTMLFormElement>) => {
    const data = new FormData(event.currentTarget);
    const field = (name: string) => String(data.get(name) ?? '');
    const hasTaxonomyPicker = data.get('taxonomyPicker') === '1';
    setDirty(true);
    setDraft((previous) => ({
      title: field('title'),
      slug: field('slug'),
      metaDescription: field('metaDescription'),
      contentMarkdown: field('contentMarkdown'),
      categorySlug: hasTaxonomyPicker ? field('categorySlug') : previous.categorySlug,
      tagSlugs: hasTaxonomyPicker ? data.getAll('tagSlugs').map(String) : previous.tagSlugs,
    }));
  };
  // A required field cannot be pointed out while it is hidden, so show it.
  const revealFields = () => setView('edit');

  const trimmedBody = draft.contentMarkdown.trim();
  const words = trimmedBody ? trimmedBody.split(/\s+/).length : (wordCount ?? 0);
  const readMins = Math.max(1, Math.round(words / 220));
  const metaLen = draft.metaDescription.length;
  const metaTooLong = metaLen > 160;
  const reading = !canEdit || view === 'read';

  return (
    <article className="relative min-w-0 flex-[999_1_600px] studio-surface border border-border bg-panel px-5 pb-7 pt-8 sm:px-9 sm:pb-9">
      <CropMarks offset={10} size={14} />

      <form
        ref={form}
        id={formId}
        action={formAction}
        // Without this a failed save would put the old text back in the fields.
        onSubmit={submitKeepingInput(formAction)}
        onChange={onFormChange}
        className="grid gap-6"
      >
        <input type="hidden" name="id" value={articleId} />
        <input type="hidden" name="expectedVersion" value={baseVersion} />

        {state.error ? (
          <div
            role="alert"
            className="flex items-start gap-2 rounded-xl border border-danger bg-danger/8 px-3 py-2.5 text-[13px] text-fg"
          >
            <CrossMark size={10} color="var(--color-danger)" className="mt-1" />
            <span>{state.error}</span>
          </div>
        ) : null}

        {state.ok && state.message ? (
          <div
            role="status"
            className="flex items-center gap-2 rounded-xl border border-border-field px-3 py-2.5 text-[13px] text-fg"
          >
            <svg
              width="14"
              height="14"
              viewBox="0 0 24 24"
              fill="none"
              stroke="var(--color-ok)"
              strokeWidth="3"
              aria-hidden="true"
            >
              <path d="M5 12l5 5 9-10" />
            </svg>
            <span>{state.message}</span>
          </div>
        ) : null}

        <div className="flex flex-wrap items-center justify-between gap-3">
          {canEdit ? (
            <div
              role="group"
              aria-label="Draft view"
              className="inline-flex overflow-hidden rounded-full border border-border"
            >
              {(['read', 'edit'] as const).map((mode) => (
                <button
                  key={mode}
                  type="button"
                  aria-pressed={view === mode}
                  onClick={() => setView(mode)}
                  className={clsx(
                    'min-h-11 min-w-[72px] cursor-pointer px-4 text-sm',
                    view === mode
                      ? 'bg-ink-950 font-semibold text-paper'
                      : 'bg-transparent text-muted hover:text-fg',
                  )}
                >
                  {mode === 'read' ? 'Read' : 'Edit'}
                </button>
              ))}
            </div>
          ) : null}
          <span className="font-mono text-xs text-muted">
            v{currentVersion} · {words.toLocaleString()} words · {readMins} min read
          </span>
        </div>

        {reading ? (
          <ArticleReader
            title={draft.title}
            metaDescription={draft.metaDescription}
            details={[
              draft.slug ? `/${draft.slug}` : '',
              draft.categorySlug,
              draft.tagSlugs.join(', '),
            ].filter(Boolean)}
            heroImageSrc={heroImageSrc}
            markdown={draft.contentMarkdown}
          />
        ) : null}

        <div className={clsx('grid grid-cols-1 gap-3.5 sm:grid-cols-2', reading && 'hidden')}>
          <label className="grid gap-1.5 sm:col-span-2" htmlFor="title">
            <span className="text-[13px] font-semibold text-fg">Title</span>
            <input
              id="title"
              name="title"
              required
              onInvalid={revealFields}
              disabled={!canEdit}
              defaultValue={initialTitle}
              className="h-12 w-full min-w-0 rounded-xl border border-border-field bg-bg px-3 text-lg font-semibold text-fg outline-none transition placeholder:text-caption focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60"
            />
          </label>

          <label className="grid gap-1.5 sm:col-span-2" htmlFor="slug">
            <span className="text-[13px] font-semibold text-fg">Slug</span>
            <input
              id="slug"
              name="slug"
              disabled={!canEdit}
              defaultValue={initialSlug}
              className={clsx(inputClass, 'font-mono text-[13px] text-accent')}
            />
          </label>

          <label className="grid gap-1.5 sm:col-span-2" htmlFor="metaDescription">
            <span className="flex items-center justify-between gap-2 text-[13px] font-semibold text-fg">
              <span>Meta description</span>
              <span
                className={clsx(
                  'font-mono text-[11px] font-normal',
                  metaTooLong ? 'text-warn' : 'text-muted',
                )}
              >
                {metaLen} / 160
              </span>
            </span>
            <textarea
              id="metaDescription"
              name="metaDescription"
              rows={2}
              disabled={!canEdit}
              defaultValue={initialMetaDescription}
              aria-describedby={metaTooLong ? 'meta-hint' : undefined}
              className={clsx(
                'w-full min-w-0 resize-y rounded-xl border bg-bg px-3 py-2.5 text-sm leading-6 text-fg outline-none transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:opacity-60',
                metaTooLong ? 'border-warn' : 'border-border-field',
              )}
            />
            {metaTooLong ? (
              <span id="meta-hint" className="text-xs text-warn">
                Trim {metaLen - 160} characters so search snippets show it whole.
              </span>
            ) : null}
          </label>

          {cmsLists ? (
            <div className="sm:col-span-2">
              <Suspense
                fallback={<p className="text-xs text-muted">Loading categories from your CMS…</p>}
              >
                <TaxonomyPicker load={cmsLists} categorySlug={categorySlug} tagSlugs={tagSlugs} />
              </Suspense>
            </div>
          ) : null}

          {canEdit ? (
            <label className="grid gap-1.5 sm:col-span-2" htmlFor="imagePrompt">
              <span className="text-[13px] font-semibold text-fg">
                Hero image prompt{' '}
                <span className="font-normal text-muted">
                  · or copy it into your own image tool
                </span>
              </span>
              <textarea
                id="imagePrompt"
                name="imagePrompt"
                rows={2}
                defaultValue={initialImagePrompt}
                className={clsx(inputClass, 'resize-y')}
              />
            </label>
          ) : null}
        </div>

        {canEdit ? (
          <label className={clsx('grid gap-1.5', reading && 'hidden')} htmlFor="contentMarkdown">
            <span className="text-[13px] font-semibold text-fg">
              Article <span className="font-normal text-muted">· Markdown</span>
            </span>
            <textarea
              id="contentMarkdown"
              name="contentMarkdown"
              required
              onInvalid={revealFields}
              rows={28}
              defaultValue={initialMarkdown}
              className="w-full resize-y rounded-xl border border-border-field bg-bg px-3.5 py-3 font-mono text-sm leading-6 text-fg outline-none transition focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent"
            />
          </label>
        ) : null}
      </form>
    </article>
  );
}
