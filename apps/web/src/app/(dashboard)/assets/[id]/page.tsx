import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  can,
  getAsset,
  getBrand,
  getOrDefaultBrandKitSnapshot,
  loadClientAnswers,
  prisma,
} from '@scribe/core';
import type { AspectRatio, TemplateBrandKit, TemplateKind } from '@scribe/templates';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { longDay } from '@/lib/calendar-days';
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
import { applyClientRequestAction } from '@/server/client-share-actions';
import {
  approveAssetAction,
  rejectAssetAction,
  requestAssetChangesAction,
  restartAssetAction,
  updateAssetSpecAction,
} from '@/server/actions';

export default async function AssetDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActor();
  const { scope } = await getActiveBrandContext(actor);
  const asset = await getAsset(prisma, actor, id, scope);
  if (!asset) notFound();

  const brand = await getBrand(prisma, actor, asset.brandId);
  if (!brand) notFound();

  const snapshot = await getOrDefaultBrandKitSnapshot(prisma, actor, brand.id, {
    organizationId: brand.organizationId,
    brandId: brand.id,
  });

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

  const latestApproval = asset.reviews.find((r) => r.decision === 'APPROVED') ?? null;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow={`${brand.name} · ${asset.kind} · v${asset.currentVersion}`}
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
              All assets
            </Link>
            {canExport ? (
              <a
                href={`/api/assets/${asset.id}/export`}
                className={buttonClass({ variant: isClean ? 'primary' : 'secondary', size: 'sm' })}
              >
                {isClean ? 'Download clean bundle (ZIP)' : 'Download DRAFT preview (ZIP)'}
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
          formatProfiles={asset.formatProfiles}
          brandKit={templateBrand}
          initialSpec={asset.spec as unknown as Record<string, unknown>}
          initialCopy={asset.copy}
          canEdit={canEdit}
          saveAction={updateAssetSpecAction.bind(null, asset.id)}
        />
      )}

      <div className="grid gap-4 lg:grid-cols-3">
        <Card
          title="Human Review Gate"
          description="Scribe never posts social media. Approving unlocks clean (non-watermarked) downloads for this exact version."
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
                  Current status is <strong>{asset.status}</strong>. Editing the spec above opens a
                  new version in review.
                </p>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted">Viewers cannot approve or reject assets.</p>
          )}
        </Card>

        <Card
          title="Automated QA (Advisory)"
          description="Deterministic checks against format profiles, contrast, claims, and facts."
        >
          {asset.qaReport ? (
            <div className="space-y-2 text-xs">
              <div className="flex items-center gap-2">
                <span>Overall:</span>
                <Badge
                  tone={
                    asset.qaReport.overall === 'pass'
                      ? 'ok'
                      : asset.qaReport.overall === 'warn'
                        ? 'warn'
                        : 'danger'
                  }
                >
                  {asset.qaReport.overall.toUpperCase()}
                </Badge>
              </div>
              {asset.qaReport.issues.length === 0 ? (
                <p className="text-muted">All automated QA checks passed.</p>
              ) : (
                <ul className="space-y-1.5">
                  {asset.qaReport.issues.map((issue, idx) => (
                    <li
                      key={`${issue.code}-${idx}`}
                      className="rounded-[4px] border border-border p-2"
                    >
                      <span className="font-mono font-semibold uppercase text-fg">
                        {issue.severity}
                      </span>
                      : <span className="text-muted">{issue.message}</span>
                    </li>
                  ))}
                </ul>
              )}
            </div>
          ) : (
            <p className="text-xs text-muted">No QA report recorded yet.</p>
          )}
        </Card>

        <Card
          title="Per-Platform Downloads & History"
          description="Download individual platform packages or inspect review history."
        >
          <div className="space-y-3 text-xs">
            {canExport ? (
              <div className="flex flex-wrap gap-2">
                {asset.formatProfiles.map((pid) => (
                  <a
                    key={pid}
                    href={`/api/assets/${asset.id}/export?profile=${encodeURIComponent(pid)}`}
                    className={buttonClass({ variant: 'secondary', size: 'sm' })}
                  >
                    {pid} {isClean ? '✓' : '(DRAFT)'}
                  </a>
                ))}
              </div>
            ) : null}

            <div className="border-t border-border pt-2">
              <div className="mb-1 font-semibold text-fg">AI Disclosure</div>
              <p className="text-muted">
                Platform label recommendation:{' '}
                <strong>{asset.aiDisclosure.recommendedPlatformLabel}</strong>
              </p>
            </div>

            <div className="border-t border-border pt-2">
              <div className="mb-1 font-semibold text-fg">Reviews ({asset.reviews.length})</div>
              {asset.reviews.length === 0 ? (
                <p className="text-muted">No reviews recorded yet.</p>
              ) : (
                <ul className="space-y-1">
                  {asset.reviews.map((r) => (
                    <li key={r.id} className="font-mono text-[11px] text-muted">
                      v{r.version} · {r.decision} by {r.reviewerEmail}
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
