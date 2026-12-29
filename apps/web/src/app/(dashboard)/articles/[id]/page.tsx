import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  articleWhere,
  can,
  getArticle,
  getArticlePublishStatus,
  getArticleRegeneration,
  getSettings,
  getSite,
  listArticleImages,
  listArticlePublishRecords,
  listSiteTaxonomy,
  loadClientAnswers,
  openReviewFlags,
  prisma,
  scopeFor,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { articleImageUrl } from '@/lib/article-image-url';
import { getActiveBrandContext } from '@/lib/brand-context';
import { STUDIO_ENABLED } from '@/lib/features';
import { Card, Disclosure, Field, StatusBadge, buttonClass, inputClass } from '@/components/ui';
import { SignatureTab } from '@/components/brand';
import { SeoScoreCard } from '@/components/seo-score-card';
import { InlineImagesCard } from '@/components/inline-images-card';
import { ActionForm } from '@/components/action-form';
import { AutoRefresh } from '@/components/auto-refresh';
import { ClientAnswerCard } from '@/components/client-answer-card';
import { ApproveConfirmButton } from '@/components/approve-confirm-button';
import { ArticleReviewEditor } from '@/components/article-review-editor';
import { SendStatus } from '@/components/send-status';
import {
  approveArticleAction,
  autoAssignTaxonomyAction,
  generateArticleImageAction,
  publishArticleAction,
  regenerateArticleAction,
  rejectArticleAction,
  repurposeArticleAction,
  requestArticleChangesAction,
  updateArticleDraftAction,
  updateArticleKeywordAction,
  uploadArticleImageAction,
} from '@/server/actions';

function siteHost(baseUrl: string, fallback: string): string {
  try {
    return new URL(baseUrl).host || fallback;
  } catch {
    return fallback;
  }
}

const EDITOR_FORM_ID = 'article-editor-form';
/** How long the category picker waits for the CMS before giving up. */
const CMS_LISTS_TIMEOUT_MS = 5_000;

export default async function ArticleDetailPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const { signed, queue } = await searchParams;
  const actor = await requireActor();
  const { scope } = await getActiveBrandContext(actor);
  const article = await getArticle(prisma, actor, id);
  if (!article) notFound();

  const signedId = typeof signed === 'string' && signed !== article.id ? signed : null;
  const [
    site,
    inlineImages,
    publishRecords,
    settings,
    articleMeta,
    queueSiblings,
    ownSendStatus,
    signedSendStatus,
    regeneration,
  ] = await Promise.all([
    getSite(prisma, actor, article.siteId),
    listArticleImages(prisma, actor, article.id),
    listArticlePublishRecords(prisma, actor, article.id),
    getSettings(prisma, actor.organizationId),
    // getArticle already proved the article is this organisation's; the filter
    // keeps this raw read from ever reaching another tenant on its own.
    prisma.article.findFirst({
      where: { ...articleWhere(scopeFor(actor)), id: article.id },
      select: {
        costUsd: true,
        reviews: {
          where: { decision: 'APPROVED' },
          orderBy: { createdAt: 'desc' },
          take: 1,
          select: {
            createdAt: true,
            reviewer: { select: { name: true, email: true } },
          },
        },
      },
    }),
    prisma.article.findMany({
      where: {
        ...articleWhere(scope),
        status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] },
      },
      orderBy: { createdAt: 'asc' },
      select: { id: true },
    }),
    getArticlePublishStatus(prisma, actor, article.id),
    signedId ? getArticlePublishStatus(prisma, actor, signedId) : null,
    getArticleRegeneration(prisma, actor, article.id),
  ]);
  if (!ownSendStatus) notFound();
  const clientAnswer = (await loadClientAnswers(prisma, actor, { articleIds: [article.id] })).get(
    `article:${article.id}`,
  );

  // Deliberately not awaited: the CMS is another server, possibly slow or down,
  // and reading the article must not wait for it. The picker streams in later;
  // null means the CMS could not be reached.
  const hasCmsLists = Boolean(site?.hasCredentials);
  const taxonomy = hasCmsLists
    ? listSiteTaxonomy(prisma, actor, article.siteId, { timeoutMs: CMS_LISTS_TIMEOUT_MS }).catch(
        () => null,
      )
    : null;

  const latestPublishRecord = publishRecords[0] ?? null;
  const hasPublished = publishRecords.some((record) => record.status === 'success');
  // Changes made during a rewrite would either be lost or make it pointless.
  const rewriting = regeneration.state === 'running';
  const canEdit = can(actor.role, 'article.edit') && !rewriting;
  const canApprove = can(actor.role, 'article.approve') && !rewriting;
  const canRequestChanges = can(actor.role, 'article.requestChanges');
  const canReject = can(actor.role, 'article.reject');
  const canPublish = can(actor.role, 'article.publish');

  const settledForVersion = publishRecords.some(
    (record) =>
      record.idempotencyKey === `publish:${article.id}:${article.currentVersion}` &&
      (record.status === 'success' || record.status === 'pending'),
  );
  const publishable =
    article.status === 'PUBLISH_FAILED' || (article.status === 'APPROVED' && !settledForVersion);
  const canApproveNow =
    canApprove && (article.status === 'PENDING_REVIEW' || article.status === 'CHANGES_REQUESTED');
  const canRequestChangesNow = canRequestChanges && article.status === 'PENDING_REVIEW';
  const canRejectNow =
    canReject &&
    article.status !== 'DRAFTING' &&
    article.status !== 'DRAFTED' &&
    article.status !== 'QA_PASSED' &&
    article.status !== 'PUBLISHING' &&
    article.status !== 'PUBLISHED' &&
    article.status !== 'REJECTED' &&
    article.status !== 'ARCHIVED';
  const canPublishNow = canPublish && publishable;

  // The event bus refused the job, so nothing is on its way: say so right away
  // instead of showing "sending" until the grace period runs out.
  const sendStatus =
    queue === 'failed' && article.status === 'APPROVED' && ownSendStatus.phase === 'sending'
      ? {
          ...ownSendStatus,
          phase: 'not_sent' as const,
          reason: 'It could not be queued for sending.',
        }
      : ownSendStatus;
  const publishMode = sendStatus.target.mode;
  // "Sent" is already covered by the Published record card.
  const showSendStatus = sendStatus.phase !== null && sendStatus.phase !== 'sent';
  const showPublishButton = canPublishNow && sendStatus.phase !== 'sending';

  const publishLabel =
    publishMode === 'live'
      ? hasPublished
        ? 'Publish the update live'
        : 'Publish live'
      : publishMode === 'draft'
        ? 'Send as draft'
        : 'Try again';

  const imageSrc = articleImageUrl(article.id, article.imageDataBase64);

  const cmsLabel = site?.cmsType === 'WORDPRESS' ? 'WordPress' : 'Strapi';
  const siteLabel = site ? siteHost(site.baseUrl, site.name) : 'site';
  const seoFlags = article.seoReport ? openReviewFlags(article.seoReport) : [];
  const openFlagsCount = seoFlags.length;
  const costUsd = Number(articleMeta?.costUsd ?? 0);
  const latestApproval = articleMeta?.reviews[0] ?? null;

  const queueIndex = queueSiblings.findIndex((s) => s.id === article.id);
  const prevId = queueIndex > 0 ? queueSiblings[queueIndex - 1]?.id : null;
  const nextId =
    queueIndex >= 0 && queueIndex < queueSiblings.length - 1
      ? queueSiblings[queueIndex + 1]?.id
      : null;

  return (
    <div className="mx-auto w-full max-w-[1400px]">
      {/* Sticky Review Header */}
      <header className="sticky top-0 z-10 mb-6 flex flex-wrap items-center justify-between gap-3 border-b border-border bg-bg py-3">
        <div className="flex min-w-0 items-center gap-3.5">
          <Link
            href="/inbox"
            aria-label="Back to inbox"
            className="flex size-11 shrink-0 items-center justify-center rounded-full border border-border text-fg no-underline hover:bg-panel-2"
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2"
              aria-hidden="true"
            >
              <path d="M15 5l-7 7 7 7" />
            </svg>
          </Link>
          <div className="hidden min-w-0 sm:block">
            <div className="font-mono text-[11px] text-muted">{siteLabel} / inbox</div>
            <div className="text-xl font-semibold tracking-tight text-fg">
              Review{' '}
              <em className="font-[family-name:var(--font-display)] text-2xl font-normal">
                editor
              </em>
            </div>
          </div>
          <StatusBadge status={article.status} />
          {queueIndex >= 0 ? (
            <nav
              aria-label="Inbox position"
              className="hidden items-center gap-1 font-mono text-xs text-muted md:flex"
            >
              {prevId ? (
                <Link
                  href={`/articles/${prevId}`}
                  aria-label="Previous article"
                  className="flex size-11 items-center justify-center rounded-xl text-fg no-underline hover:bg-panel-2"
                >
                  ‹
                </Link>
              ) : (
                <span className="flex size-11 items-center justify-center text-caption">‹</span>
              )}
              <span>
                {queueIndex + 1} / {queueSiblings.length}
              </span>
              {nextId ? (
                <Link
                  href={`/articles/${nextId}`}
                  aria-label="Next article"
                  className="flex size-11 items-center justify-center rounded-xl text-fg no-underline hover:bg-panel-2"
                >
                  ›
                </Link>
              ) : (
                <span className="flex size-11 items-center justify-center text-caption">›</span>
              )}
            </nav>
          ) : null}
        </div>

        <div className="flex flex-wrap items-center gap-2.5">
          {openFlagsCount > 0 ? (
            <a
              href="#flags"
              className="hidden min-h-11 items-center font-mono text-xs text-warn no-underline hover:underline sm:inline-flex"
            >
              {openFlagsCount} open {openFlagsCount === 1 ? 'flag' : 'flags'}
            </a>
          ) : null}
          {canEdit ? (
            <button
              type="submit"
              form={EDITOR_FORM_ID}
              className={buttonClass({ variant: 'secondary' })}
            >
              <span
                id="editor-dirty-dot"
                aria-hidden="true"
                className="hidden size-[7px] rounded-full bg-warn"
              />
              <span>Save edits</span>
            </button>
          ) : null}
          {canApproveNow ? (
            <ApproveConfirmButton
              key={article.id}
              articleId={article.id}
              editorFormId={EDITOR_FORM_ID}
              version={article.currentVersion}
              target={sendStatus.target}
              cmsLabel={cmsLabel}
              siteLabel={siteLabel}
              openFlagsCount={openFlagsCount}
              canPublish={canPublish}
              action={approveArticleAction}
            />
          ) : latestApproval ? (
            <SignatureTab
              actor={latestApproval.reviewer.name ?? latestApproval.reviewer.email}
              time={latestApproval.createdAt.toISOString().slice(11, 16)}
            />
          ) : null}
        </div>
      </header>

      {signedSendStatus?.phase ? (
        <div className="mb-6">
          <SendStatus key={signedSendStatus.articleId} initial={signedSendStatus} />
        </div>
      ) : null}

      {regeneration.state === 'idle' ? null : (
        <p
          role="status"
          className={`mb-6 rounded-xl border px-3 py-2 text-[13px] leading-5 ${
            rewriting ? 'border-border-field text-fg' : 'border-warn-line bg-warn-soft text-warn'
          }`}
        >
          {regeneration.state === 'running'
            ? 'The AI is rewriting this article. This takes a few minutes, and the new text appears here by itself.'
            : `The rewrite did not work, so the text is unchanged. ${regeneration.reason}`}
        </p>
      )}
      {rewriting ? <AutoRefresh /> : null}

      {/* Above the text: below it, nobody would notice that sending failed. */}
      {showSendStatus || showPublishButton ? (
        <section className="mb-6 grid gap-3 studio-surface border border-border bg-panel p-[18px]">
          <h2 className="text-[15px] font-bold text-fg">Publishing</h2>
          {showSendStatus ? (
            <SendStatus
              key={`${sendStatus.phase}:${sendStatus.reason ?? ''}`}
              initial={sendStatus}
              onArticlePage
            />
          ) : null}
          {showPublishButton ? (
            <ActionForm
              action={publishArticleAction}
              submitLabel={publishLabel}
              pendingLabel="Publishing…"
              submitVariant="primary"
            >
              <input type="hidden" name="id" value={article.id} />
            </ActionForm>
          ) : null}
        </section>
      ) : null}

      <div className="flex flex-wrap items-start gap-6">
        <ArticleReviewEditor
          key={`${article.id}:${article.regenAttempts}`}
          articleId={article.id}
          formId={EDITOR_FORM_ID}
          canEdit={canEdit}
          currentVersion={article.currentVersion}
          initialTitle={article.title ?? ''}
          initialSlug={article.slug ?? ''}
          initialMetaDescription={article.metaDescription ?? ''}
          initialImagePrompt={article.imagePrompt ?? ''}
          initialMarkdown={article.contentMarkdown ?? ''}
          taxonomy={taxonomy}
          categorySlug={article.categorySlug}
          tagSlugs={article.tagSlugs}
          heroImageSrc={imageSrc}
          wordCount={article.wordCount}
          action={updateArticleDraftAction}
        />

        <aside aria-label="Review panel" className="flex min-w-0 flex-[1_1_300px] flex-col gap-4">
          {clientAnswer ? <ClientAnswerCard answer={clientAnswer} /> : null}

          {/* Before you sign */}
          {openFlagsCount > 0 ? (
            <section
              id="flags"
              className="grid gap-3 studio-surface border border-border bg-panel p-[18px]"
            >
              <h2 className="text-[15px] font-bold text-fg">
                Before you sign{' '}
                <span className="ml-1 font-mono text-xs font-normal text-warn">
                  {openFlagsCount} open
                </span>
              </h2>
              <ul className="grid gap-2.5 text-[13px] leading-[1.45]">
                {seoFlags.map((flag, idx) => (
                  <li key={idx} className="flex gap-2.5">
                    <span className="w-[34px] shrink-0 font-mono text-[11px] text-warn">seo</span>
                    <span className="text-fg-soft">{flag}</span>
                  </li>
                ))}
              </ul>
              <p className="text-xs leading-5 text-muted">
                You can still approve. Open flags are listed in the confirmation and the audit log.
              </p>
            </section>
          ) : null}

          {/* Published record */}
          {latestPublishRecord?.status === 'success' ? (
            <section className="grid gap-2.5 studio-surface border border-border bg-panel p-[18px]">
              <div className="flex items-center justify-between gap-2">
                <h2 className="text-[15px] font-bold text-fg">Published record</h2>
                {latestApproval ? (
                  <SignatureTab
                    actor={latestApproval.reviewer.name ?? latestApproval.reviewer.email}
                  />
                ) : null}
              </div>
              {latestPublishRecord.url ? (
                <a
                  href={latestPublishRecord.url}
                  target="_blank"
                  rel="noreferrer"
                  className="break-all font-mono text-xs text-accent hover:underline"
                >
                  {latestPublishRecord.url}
                </a>
              ) : (
                <p className="text-sm text-muted">
                  Saved in {cmsLabel} as a draft. Publish it there when you&apos;re ready.
                </p>
              )}
            </section>
          ) : null}

          {/* Review actions (Request changes / Reject) */}
          <Card title="Review actions">
            {canRequestChangesNow || canRejectNow ? (
              <div className="grid gap-3">
                {canRequestChangesNow ? (
                  <ActionForm
                    action={requestArticleChangesAction}
                    submitLabel="Request changes"
                    pendingLabel="Sending…"
                    submitVariant="secondary"
                  >
                    <input type="hidden" name="id" value={article.id} />
                    <Field
                      label="Note for the record"
                      name="reason"
                      hint="Optional. Saved in the audit log."
                    >
                      <textarea
                        id="reason"
                        name="reason"
                        rows={2}
                        placeholder="Optional. Saved in the audit log."
                        className={inputClass}
                      />
                    </Field>
                  </ActionForm>
                ) : null}
                {canRejectNow ? (
                  <ActionForm
                    action={rejectArticleAction}
                    submitLabel="Reject"
                    pendingLabel="Rejecting…"
                    submitVariant="danger"
                    className={canRequestChangesNow ? 'border-t border-border pt-3' : undefined}
                  >
                    <input type="hidden" name="id" value={article.id} />
                    <Field label="Rejection reason" name="reject-reason" hint="Optional">
                      <textarea
                        id="reject-reason"
                        name="reason"
                        rows={2}
                        placeholder="Optional"
                        className={inputClass}
                      />
                    </Field>
                  </ActionForm>
                ) : null}
                {canApproveNow ? (
                  <p className="text-xs leading-5 text-muted">
                    Approve, at the top, signs what is on screen with your name.{' '}
                    {!canPublish
                      ? 'An admin then sends it to the CMS.'
                      : publishMode === 'live'
                        ? `It then goes live on ${siteLabel} right away.`
                        : publishMode === 'draft'
                          ? `It then goes to ${cmsLabel} as a draft, not public.`
                          : `It can't be sent yet. ${sendStatus.target.blocker ?? ''}`}
                  </p>
                ) : null}
              </div>
            ) : (
              <p className="text-[13px] leading-5 text-muted">
                {article.status === 'PUBLISHING'
                  ? 'Publishing in progress.'
                  : article.status === 'PUBLISHED'
                    ? 'This article has been signed and sent to the CMS.'
                    : 'No review actions available in this status.'}
              </p>
            )}
          </Card>

          <SeoScoreCard report={article.seoReport} />

          {/* Article metadata */}
          <Card title="Article metadata">
            <dl className="grid gap-2 text-[13px]">
              <div className="flex flex-wrap justify-between gap-x-2.5 gap-y-1">
                <dt className="text-muted">Keyword</dt>
                <dd className="break-all font-mono text-accent">{article.keyword ?? 'None'}</dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-2.5 gap-y-1">
                <dt className="text-muted">Sends to</dt>
                <dd className="text-fg">
                  {cmsLabel} · {siteLabel}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-2.5 gap-y-1">
                <dt className="text-muted">AI cost</dt>
                <dd className="font-mono text-fg">
                  ${costUsd.toFixed(2)} / ${settings.per_article_cost_ceiling_usd.toFixed(2)}
                </dd>
              </div>
              <div className="flex flex-wrap justify-between gap-x-2.5 gap-y-1">
                <dt className="text-muted">Model</dt>
                <dd className="truncate font-mono text-xs text-fg-soft">
                  {article.llmModel ?? 'Unknown'}
                </dd>
              </div>
            </dl>
            {canEdit ? (
              <div className="mt-3 border-t border-border pt-3">
                <Disclosure summary="Edit primary keyword">
                  <ActionForm
                    action={updateArticleKeywordAction}
                    submitLabel="Save keyword & re-score"
                    pendingLabel="Re-scoring…"
                    submitVariant="secondary"
                  >
                    <input type="hidden" name="id" value={article.id} />
                    <Field label="Keyword" name="keyword">
                      <input
                        id="keyword"
                        name="keyword"
                        required
                        defaultValue={article.keyword ?? ''}
                        className={inputClass}
                      />
                    </Field>
                  </ActionForm>
                </Disclosure>
              </div>
            ) : null}
          </Card>

          {/* Regenerate with AI. The notice at the top is out of sight from here. */}
          {rewriting ? (
            <p className="rounded-xl border border-border-field px-3 py-2 text-[13px] leading-5 text-fg">
              Rewriting now. The new text appears by itself in a few minutes.
            </p>
          ) : null}
          {canEdit && article.status !== 'PUBLISHING' ? (
            <Disclosure summary="Regenerate with AI" hint={`v${article.currentVersion + 1}`}>
              <ActionForm
                action={regenerateArticleAction}
                submitLabel={`Regenerate as v${article.currentVersion + 1}`}
                pendingLabel="Starting…"
                submitVariant="secondary"
              >
                <input type="hidden" name="id" value={article.id} />
                <Field
                  label="Comments for the rewrite"
                  name="comments"
                  hint="Current SEO findings are sent automatically."
                >
                  <textarea id="comments" name="comments" rows={3} className={inputClass} />
                </Field>
              </ActionForm>
            </Disclosure>
          ) : null}

          {canEdit && hasCmsLists ? (
            <Disclosure summary="AI taxonomy">
              <p className="text-xs leading-5 text-muted">
                Classify this article into your CMS categories and tags without rewriting copy.
              </p>
              <ActionForm
                action={autoAssignTaxonomyAction}
                submitLabel="Auto-assign category & tags"
                pendingLabel="Classifying…"
                submitVariant="secondary"
              >
                <input type="hidden" name="id" value={article.id} />
              </ActionForm>
            </Disclosure>
          ) : null}

          {canEdit ? (
            <Disclosure summary="Hero image">
              <ActionForm
                action={generateArticleImageAction}
                submitLabel={imageSrc ? 'Generate a new hero image' : 'Generate hero image'}
                pendingLabel="Generating…"
                submitVariant="secondary"
                className="mb-4 border-b border-border pb-4"
              >
                <input type="hidden" name="id" value={article.id} />
                <p className="text-xs leading-5 text-muted">
                  {article.imagePrompt?.trim()
                    ? 'Uses the saved hero image prompt. Takes up to a minute or two.'
                    : 'Add a hero image prompt to the draft and save it first.'}
                </p>
              </ActionForm>
              <ActionForm
                action={uploadArticleImageAction}
                submitLabel={imageSrc ? 'Replace hero image' : 'Upload hero image'}
                pendingLabel="Uploading…"
                submitVariant="secondary"
              >
                <input type="hidden" name="id" value={article.id} />
                <Field
                  label="Image file"
                  name="imageFile"
                  hint="JPEG, PNG, WebP, AVIF, or GIF. Max 5 MB."
                >
                  <input
                    id="imageFile"
                    name="imageFile"
                    type="file"
                    accept="image/jpeg,image/png,image/webp,image/avif,image/gif"
                    required
                    className={inputClass}
                  />
                </Field>
              </ActionForm>
            </Disclosure>
          ) : null}

          <InlineImagesCard articleId={article.id} images={inlineImages} canEdit={canEdit} />

          {STUDIO_ENABLED && can(actor.role, 'campaign.create') ? (
            <Disclosure summary="Repurpose into campaign">
              <p className="text-xs leading-5 text-muted">
                Turn this article into a social campaign across carousels, posts, stories, and
                reels.
              </p>
              <ActionForm
                action={repurposeArticleAction.bind(null, article.id)}
                submitLabel="Repurpose into campaign"
                pendingLabel="Creating…"
                submitVariant="secondary"
              >
                <></>
              </ActionForm>
            </Disclosure>
          ) : null}
        </aside>
      </div>
    </div>
  );
}
