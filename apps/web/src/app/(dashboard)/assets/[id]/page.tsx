import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  can,
  getAsset,
  getBrand,
  getFormatProfile,
  getOrDefaultBrandKitSnapshot,
  loadClientAnswers,
  prisma,
  scopeFor,
  type AssetDetailDTO,
} from '@scribe/core';
import type { AspectRatio, TemplateBrandKit, TemplateKind } from '@scribe/templates';
import { previewFontFamilies } from '@/lib/brand-fonts';
import { requireActor } from '@/lib/session';
import { longDay } from '@/lib/calendar-days';
import { FORMAT_LABELS } from '@/lib/format-labels';
import {
  Badge,
  Card,
  Field,
  PageHeader,
  StatusBadge,
  buttonClass,
  inputClass,
} from '@/components/ui';
import { SignatureTab } from '@/components/brand';
import { ActionForm } from '@/components/action-form';
import { ClientAnswerCard } from '@/components/client-answer-card';
import { AssetResult } from '@/components/asset-result';
import { AssetStudio } from '@/components/asset-studio';
import { BrandFonts } from '@/components/brand-fonts';
import { applyClientRequestAction } from '@/server/client-share-actions';
import {
  approveAssetAction,
  rejectAssetAction,
  requestAssetChangesAction,
  restartAssetAction,
  updateAssetSpecAction,
} from '@/server/actions';

const CHECK_LABELS = {
  pass: 'All good',
  info: 'Note',
  warn: 'Worth a look',
  fail: 'Needs fixing',
} as const;

const REVIEW_LABELS: Record<AssetDetailDTO['reviews'][number]['decision'], string> = {
  APPROVED: 'Approved',
  CHANGES_REQUESTED: 'Changes requested',
  REJECTED: 'Rejected',
};

const AI_LABEL_ADVICE: Record<AssetDetailDTO['aiDisclosure']['recommendedPlatformLabel'], string> =
  {
    none: 'No AI label is needed when you post this.',
    ai_assisted: 'Written with help from AI. Say so if the platform asks.',
    made_with_ai: 'Turn on the platform’s “made with AI” label when you post this.',
  };

/** What a person posts: the video, the PDF of a deck, or the images. */
function filesToShare(asset: AssetDetailDTO): Array<{ url: string; name: string }> {
  const outputs = asset.outputs.filter((output) => output.version === asset.currentVersion);
  const file = (output: (typeof outputs)[number], name: string) => ({
    url: `/api/media/${output.mediaFileId}`,
    name,
  });
  const video = outputs.find((output) => output.role === 'final_video');
  if (video) return [file(video, 'reel.mp4')];
  const pdf = asset.kind === 'SLIDES' ? outputs.find((output) => output.role === 'pdf') : undefined;
  if (pdf) return [file(pdf, 'slides.pdf')];
  return outputs
    .filter((output) => output.role === 'slide' || output.role === 'cover')
    .sort((a, b) => a.index - b.index)
    .map((output, i) => file(output, `image-${i + 1}.png`));
}

export default async function AssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActor();
  // Not narrowed to the brand picked in the menu: links in the inbox, in emails
  // and on the calendar lead to every brand of the organisation.
  const scope = scopeFor(actor);
  const asset = await getAsset(prisma, actor, id, scope);
  if (!asset) notFound();

  const brand = await getBrand(prisma, actor, asset.brandId);
  if (!brand) notFound();

  const snapshot = await getOrDefaultBrandKitSnapshot(
    prisma,
    actor,
    brand.id,
    scopeFor(actor, brand.id),
  );

  const clientAnswer = (
    await loadClientAnswers(prisma, actor, { assetIds: [asset.id] }, scope)
  ).get(`asset:${asset.id}`);

  const canEdit = can(actor.role, 'asset.edit');
  const canApprove = can(actor.role, 'asset.approve');
  const canExport = can(actor.role, 'asset.export');
  const isClean = asset.status === 'APPROVED';

  const logoId =
    snapshot.logos.primaryMediaFileId ??
    snapshot.logos.onLightMediaFileId ??
    snapshot.logos.onDarkMediaFileId;

  const templateBrand: TemplateBrandKit = {
    brandName: brand.name,
    handle: snapshot.handles.instagram ?? snapshot.handles.linkedin ?? snapshot.handles.x,
    logoUrl: logoId ? `/api/media/${logoId}` : null,
    schemes: snapshot.palette.schemes,
    headingFont: snapshot.typography.heading.family,
    bodyFont: snapshot.typography.body.family,
    cornerRadiusPx: snapshot.visualStyle.cornerRadiusPx,
    logoPlacement: snapshot.visualStyle.logoPlacement,
    watermarkEnabled: snapshot.visualStyle.watermarkEnabled,
  };

  const aspectRatio = (
    asset.aspectRatio === '4:5' ||
    asset.aspectRatio === '1:1' ||
    asset.aspectRatio === '9:16' ||
    asset.aspectRatio === '16:9'
      ? asset.aspectRatio
      : '4:5'
  ) as AspectRatio;

  const platforms = (
    asset.formatProfiles.length > 0 ? asset.formatProfiles : ['instagram_feed']
  ).map((profile) => ({ id: profile, label: getFormatProfile(profile)?.label ?? profile }));

  const latestApproval = asset.reviews.find((r) => r.decision === 'APPROVED') ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={`${brand.name} · ${FORMAT_LABELS[asset.kind]} · v${asset.currentVersion}`}
        title={asset.title}
        description={[
          asset.scheduledOn ? `Planned for ${longDay(asset.scheduledOn)}` : null,
          asset.postedAt ? 'Posted' : null,
          `Cost $${asset.costUsd.toFixed(4)}`,
        ]
          .filter(Boolean)
          .join(' · ')}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={asset.status} />
            {latestApproval && isClean ? (
              <SignatureTab actor={latestApproval.reviewerEmail} />
            ) : null}
            <Link href="/assets" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              All pieces
            </Link>
            {canExport ? (
              <a
                href={`/api/assets/${asset.id}/export`}
                className={buttonClass({ variant: isClean ? 'primary' : 'secondary', size: 'sm' })}
              >
                {isClean ? 'Download (ZIP)' : 'Download draft (ZIP)'}
              </a>
            ) : null}
          </div>
        }
      />

      {clientAnswer && asset.status === 'APPROVED' ? (
        <ClientAnswerCard
          answer={clientAnswer}
          {...(canEdit && canApprove
            ? { applyAction: applyClientRequestAction.bind(null, asset.id) }
            : {})}
        />
      ) : null}

      <AssetResult
        asset={asset}
        canEdit={canEdit}
        restartAction={restartAssetAction.bind(null, asset.id)}
      />

      <BrandFonts families={previewFontFamilies(snapshot.typography)} />
      {asset.status === 'PLANNED' ? null : (
        <AssetStudio
          // Remount when the worker saves a new version, or the form keeps the old text.
          key={asset.currentVersion}
          assetId={asset.id}
          kind={asset.kind as TemplateKind}
          initialTitle={asset.title}
          initialTemplateId={asset.templateId}
          aspectRatio={aspectRatio}
          language={asset.language}
          platforms={platforms}
          brandKit={templateBrand}
          initialSpec={asset.spec as unknown as Record<string, unknown>}
          initialCopy={asset.copy}
          canEdit={canEdit}
          shareFiles={canExport && isClean ? filesToShare(asset) : []}
          saveAction={updateAssetSpecAction.bind(null, asset.id)}
        />
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card
          title="Your decision"
          description="Plurafold never posts for you. Approve this version to download it without the draft mark."
        >
          {canApprove ? (
            <div className="space-y-4">
              {asset.status === 'PENDING_REVIEW' ? (
                <>
                  <ActionForm
                    action={approveAssetAction.bind(null, asset.id)}
                    submitLabel="Approve for download"
                    pendingLabel="Approving…"
                    submitVariant="approve"
                  >
                    <Field label="Approval note (optional)" name="reason">
                      <input
                        id="reason"
                        name="reason"
                        placeholder="Ready to post"
                        className={inputClass}
                      />
                    </Field>
                  </ActionForm>
                  <ActionForm
                    action={requestAssetChangesAction.bind(null, asset.id)}
                    submitLabel="Request changes"
                    pendingLabel="Sending…"
                    submitVariant="secondary"
                  >
                    <Field label="What needs changing?" name="reason">
                      <input
                        id="reason-chg"
                        name="reason"
                        required
                        placeholder="Shorten slide 2"
                        className={inputClass}
                      />
                    </Field>
                  </ActionForm>
                  <ActionForm
                    action={rejectAssetAction.bind(null, asset.id)}
                    submitLabel="Reject"
                    pendingLabel="Rejecting…"
                    submitVariant="danger"
                  >
                    <Field label="Rejection reason" name="reason">
                      <input
                        id="reason-rej"
                        name="reason"
                        required
                        placeholder="Off-brand angle"
                        className={inputClass}
                      />
                    </Field>
                  </ActionForm>
                </>
              ) : (
                <p className="text-xs text-muted">
                  Nothing to decide right now. If you edit the content above, a new version comes
                  back here for review.
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted">Only Admins and Editors can approve or reject.</p>
          )}
        </Card>

        <Card
          title="Automatic checks"
          description="Sizes, readable colors, claims and facts. They help you decide; they do not block you."
        >
          {asset.qaReport ? (
            <div className="space-y-2 text-xs">
              <div className="flex items-center gap-2">
                <span>Result:</span>
                <Badge
                  tone={
                    asset.qaReport.overall === 'pass'
                      ? 'ok'
                      : asset.qaReport.overall === 'warn'
                        ? 'warn'
                        : 'danger'
                  }
                >
                  {CHECK_LABELS[asset.qaReport.overall]}
                </Badge>
              </div>
              {asset.qaReport.issues.length === 0 ? (
                <p className="text-muted">No problems found.</p>
              ) : (
                <ul className="space-y-1.5">
                  {asset.qaReport.issues.map((issue, idx) => (
                    <li
                      key={`${issue.code}-${idx}`}
                      className="rounded-xl border border-border p-2"
                    >
                      <span className="font-semibold text-fg">{CHECK_LABELS[issue.severity]}</span>:{' '}
                      <span className="text-muted">{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted">Not checked yet.</p>
          )}
        </Card>

        <Card
          title="Downloads and history"
          description="Download for one platform, or see who decided what."
        >
          <div className="space-y-3 text-xs">
            {canExport ? (
              <div className="flex flex-wrap gap-2">
                {platforms.map(({ id: profile, label }) => (
                  <a
                    key={profile}
                    href={`/api/assets/${asset.id}/export?profile=${encodeURIComponent(profile)}`}
                    className={buttonClass({ variant: 'secondary', size: 'sm' })}
                  >
                    {label} {isClean ? '' : '(draft)'}
                  </a>
                ))}
              </div>
            ) : null}

            <div className="border-t border-border pt-2">
              <div className="mb-1 font-semibold text-fg">AI label</div>
              <p className="text-muted">
                {AI_LABEL_ADVICE[asset.aiDisclosure.recommendedPlatformLabel]}
              </p>
            </div>

            <div className="border-t border-border pt-2">
              <div className="mb-1 font-semibold text-fg">Decisions ({asset.reviews.length})</div>
              {asset.reviews.length === 0 ? (
                <p className="text-muted">No decisions yet.</p>
              ) : (
                <ul className="space-y-1">
                  {asset.reviews.map((r) => (
                    <li key={r.id} className="font-mono text-[11px] text-muted">
                      v{r.version} · {REVIEW_LABELS[r.decision]} by {r.reviewerEmail}
                      {r.reason ? ` — ${r.reason}` : ''}
                    </li>
                  ))}
                </ul>
              )}
            </div>
          </div>
        </Card>
      </div>
    </div>
  );
}
