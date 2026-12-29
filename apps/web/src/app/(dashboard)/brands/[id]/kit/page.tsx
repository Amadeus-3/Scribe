import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  MAX_UPLOAD_BYTES,
  can,
  getBrand,
  getOrDefaultBrandKitSnapshot,
  listBrandMediaFiles,
  listBrandKitSuggestions,
  listBrandKitVersions,
  prisma,
  scopeFor,
  type BrandKitSuggestionPayload,
} from '@scribe/core';
import type { TemplateBrandKit } from '@scribe/templates';
import { requireActor } from '@/lib/session';
import {
  Badge,
  Card,
  EmptyState,
  Field,
  PageHeader,
  StatusBadge,
  buttonClass,
  inputClass,
} from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { BrandCheckPreview } from '@/components/brand-check-preview';
import { FileInput } from '@/components/file-input';
import { InlineActionForm } from '@/components/inline-action-form';
import {
  applyBrandKitSuggestionAction,
  dismissBrandKitSuggestionAction,
  extractBrandFromSiteAction,
  removeBrandLogoAction,
  saveBrandKitAction,
  setBrandLogoAction,
} from '@/server/actions';

/** What was found, in the order people check it. Empty parts are left out. */
function suggestedFacts({
  voice,
  context,
  handles,
}: BrandKitSuggestionPayload): Array<[label: string, value: string]> {
  const { linkInBioPolicy: _unused, ...profiles } = handles;
  const facts: Array<[string, string | undefined]> = [
    ['About the brand', context.summary],
    ['Tone of voice', voice.tone],
    ['Audience', voice.audience],
    ['What it offers', context.offerings?.map((offering) => offering.name).join(', ')],
    ['What sets it apart', context.differentiators?.join('; ')],
    ['Proof points', context.proofPoints?.map((point) => point.claim).join('; ')],
    ['Preferred terms', context.terminology?.preferred.join(', ')],
    ['Claims to never make', context.restrictedClaims?.join('; ')],
    [
      'Social profiles',
      Object.entries(profiles)
        .map(([network, handle]) => `${network} ${handle}`)
        .join(', '),
    ],
  ];
  return facts.flatMap(([label, value]) => (value ? [[label, value]] : []));
}

export default async function BrandKitPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActor();
  const brand = await getBrand(prisma, actor, id);
  if (!brand) notFound();

  const [snapshot, versions, suggestions, mediaFiles] = await Promise.all([
    getOrDefaultBrandKitSnapshot(prisma, actor, brand.id, scopeFor(actor, brand.id)),
    listBrandKitVersions(prisma, actor, brand.id, scopeFor(actor, brand.id)),
    listBrandKitSuggestions(prisma, actor, brand.id, scopeFor(actor, brand.id)),
    listBrandMediaFiles(prisma, actor, brand.id, {}, scopeFor(actor, brand.id)),
  ]);
  const libraryImages = mediaFiles.filter(
    (file) => file.mimeType.startsWith('image/') && file.source !== 'RENDERED',
  );

  const canEdit = can(actor.role, 'brandKit.update');
  const pendingSuggestions = suggestions.filter((s) => s.status === 'pending');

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

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Brand kit"
        title={brand.name}
        description={`Version ${snapshot.version}. The colors, fonts, logo and words used for everything made for this brand.`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={brand.status} />
            <Link
              href={`/brands/${brand.id}`}
              className={buttonClass({ variant: 'secondary', size: 'sm' })}
            >
              Brand settings
            </Link>
            <Link href="/assets" className={buttonClass({ variant: 'primary', size: 'sm' })}>
              Create asset
            </Link>
          </div>
        }
      />

      <Card title="Preview" description="How this brand looks on each kind of content.">
        <BrandCheckPreview brand={templateBrand} languages={brand.languages} />
      </Card>

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_0.8fr]">
        <Card
          title="Edit the brand kit"
          description="Each save makes a new version. Content that is already made does not change."
        >
          {canEdit ? (
            <ActionForm
              action={saveBrandKitAction.bind(null, brand.id)}
              submitLabel="Save brand kit"
            >
              <Field
                label="Colors"
                name="paletteColors"
                hint="1 to 6 color codes like #2563eb, separated by commas. The first is the main color. We adjust them where text would be hard to read."
              >
                <input
                  id="paletteColors"
                  name="paletteColors"
                  required
                  defaultValue={snapshot.palette.inputs.join(', ')}
                  className={inputClass}
                />
              </Field>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Heading font" name="headingFont">
                  <input
                    id="headingFont"
                    name="headingFont"
                    defaultValue={snapshot.typography.heading.family}
                    className={inputClass}
                  />
                </Field>
                <Field label="Body font" name="bodyFont">
                  <input
                    id="bodyFont"
                    name="bodyFont"
                    defaultValue={snapshot.typography.body.family}
                    className={inputClass}
                  />
                </Field>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                {/* A saved form resets, and a select would go back to the value it first
                    loaded with: the key makes it start again from the saved one. */}
                <Field label="Emojis" name="emojiPolicy">
                  <select
                    key={snapshot.voice.emojiPolicy}
                    id="emojiPolicy"
                    name="emojiPolicy"
                    defaultValue={snapshot.voice.emojiPolicy}
                    className={inputClass}
                  >
                    <option value="none">None</option>
                    <option value="sparing">A few</option>
                    <option value="expressive">Many</option>
                  </select>
                </Field>
                <Field label="Picture style" name="imageryStyle">
                  <select
                    key={snapshot.visualStyle.imageryStyle}
                    id="imageryStyle"
                    name="imageryStyle"
                    defaultValue={snapshot.visualStyle.imageryStyle}
                    className={inputClass}
                  >
                    <option value="photo">Editorial photo</option>
                    <option value="illustration">Illustration</option>
                    <option value="3d">3D render</option>
                    <option value="flat">Flat graphic</option>
                    <option value="abstract">Abstract</option>
                  </select>
                </Field>
                <Field label="Rounded corners (0 to 48)" name="cornerRadiusPx">
                  <input
                    id="cornerRadiusPx"
                    name="cornerRadiusPx"
                    type="number"
                    min={0}
                    max={48}
                    defaultValue={snapshot.visualStyle.cornerRadiusPx}
                    className={inputClass}
                  />
                </Field>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Tone of voice" name="tone">
                  <input
                    id="tone"
                    name="tone"
                    defaultValue={snapshot.voice.tone}
                    className={inputClass}
                  />
                </Field>
                <Field label="Target audience" name="audience">
                  <input
                    id="audience"
                    name="audience"
                    defaultValue={snapshot.voice.audience}
                    className={inputClass}
                  />
                </Field>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Reading level" name="readingLevel">
                  <input
                    id="readingLevel"
                    name="readingLevel"
                    defaultValue={snapshot.voice.readingLevel}
                    className={inputClass}
                  />
                </Field>
                <Field label="Usual call to action" name="defaultCta">
                  <input
                    id="defaultCta"
                    name="defaultCta"
                    defaultValue={snapshot.voice.defaultCta}
                    className={inputClass}
                  />
                </Field>
              </div>

              <Field
                label="About the brand"
                name="contextSummary"
                hint="What it does, for whom, and why it matters. The AI reads this before it writes anything."
              >
                <textarea
                  id="contextSummary"
                  name="contextSummary"
                  rows={3}
                  defaultValue={snapshot.context.summary}
                  className={inputClass}
                />
              </Field>

              <Field
                label="Proof points"
                name="proofPoints"
                hint="One per line, like: 4,000 bikes repaired | https://example.com/about. The AI may only use facts from this list."
              >
                <textarea
                  id="proofPoints"
                  name="proofPoints"
                  rows={3}
                  defaultValue={snapshot.context.proofPoints
                    .map((p) => `${p.claim} | ${p.sourceUrl}`)
                    .join('\n')}
                  className={inputClass}
                />
              </Field>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="What sets it apart (one per line)" name="differentiators">
                  <textarea
                    id="differentiators"
                    name="differentiators"
                    rows={3}
                    defaultValue={snapshot.context.differentiators.join('\n')}
                    className={inputClass}
                  />
                </Field>
                <Field
                  label="Claims to never make (one per line)"
                  name="restrictedClaims"
                  hint="For example medical, financial or legal promises."
                >
                  <textarea
                    id="restrictedClaims"
                    name="restrictedClaims"
                    rows={3}
                    defaultValue={snapshot.context.restrictedClaims.join('\n')}
                    className={inputClass}
                  />
                </Field>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Banned phrases (separated by commas)" name="bannedPhrases">
                  <input
                    id="bannedPhrases"
                    name="bannedPhrases"
                    defaultValue={snapshot.voice.bannedPhrases.join(', ')}
                    className={inputClass}
                  />
                </Field>
                <Field label="Required disclaimer" name="requiredDisclaimer">
                  <input
                    id="requiredDisclaimer"
                    name="requiredDisclaimer"
                    defaultValue={snapshot.voice.requiredDisclaimer ?? ''}
                    className={inputClass}
                  />
                </Field>
              </div>

              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Preferred terms" name="terminologyPreferred">
                  <input
                    id="terminologyPreferred"
                    name="terminologyPreferred"
                    defaultValue={snapshot.context.terminology.preferred.join(', ')}
                    className={inputClass}
                  />
                </Field>
                <Field label="Exact product names" name="productNames">
                  <input
                    id="productNames"
                    name="productNames"
                    defaultValue={snapshot.context.terminology.productNames.join(', ')}
                    className={inputClass}
                  />
                </Field>
                <Field label="Terms to avoid" name="terminologyAvoid">
                  <input
                    id="terminologyAvoid"
                    name="terminologyAvoid"
                    defaultValue={snapshot.context.terminology.avoid.join(', ')}
                    className={inputClass}
                  />
                </Field>
              </div>

              <Field label="Added to every picture request" name="promptSuffix">
                <input
                  id="promptSuffix"
                  name="promptSuffix"
                  defaultValue={snapshot.visualStyle.promptSuffix}
                  className={inputClass}
                />
              </Field>

              <div className="grid gap-3 sm:grid-cols-3">
                <Field label="Instagram handle" name="handleInstagram">
                  <input
                    id="handleInstagram"
                    name="handleInstagram"
                    defaultValue={snapshot.handles.instagram ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="LinkedIn handle" name="handleLinkedin">
                  <input
                    id="handleLinkedin"
                    name="handleLinkedin"
                    defaultValue={snapshot.handles.linkedin ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="TikTok handle" name="handleTiktok">
                  <input
                    id="handleTiktok"
                    name="handleTiktok"
                    defaultValue={snapshot.handles.tiktok ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="YouTube handle" name="handleYoutube">
                  <input
                    id="handleYoutube"
                    name="handleYoutube"
                    defaultValue={snapshot.handles.youtube ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="X handle" name="handleX">
                  <input
                    id="handleX"
                    name="handleX"
                    defaultValue={snapshot.handles.x ?? ''}
                    className={inputClass}
                  />
                </Field>
                <Field label="How to mention the link in bio" name="linkInBioPolicy">
                  <input
                    id="linkInBioPolicy"
                    name="linkInBioPolicy"
                    defaultValue={snapshot.handles.linkInBioPolicy}
                    className={inputClass}
                  />
                </Field>
              </div>
            </ActionForm>
          ) : (
            <p className="text-sm text-muted">Only Admins can change the brand kit.</p>
          )}
        </Card>

        <div className="space-y-4">
          <Card title="Logo" description="Shown on the posts, stories and slides of this brand.">
            {logoId ? (
              <div className="mb-4 space-y-3">
                {/* On both, because a logo that only works on one is easy to miss. */}
                <div className="grid grid-cols-2 gap-2">
                  {['bg-white', 'bg-black'].map((background, index) => (
                    <div
                      key={background}
                      className={`flex h-24 items-center justify-center rounded-xl border border-border p-3 ${background}`}
                    >
                      <img
                        src={`/api/media/${logoId}`}
                        alt={index === 0 ? `${brand.name} logo` : ''}
                        className="max-h-full max-w-full object-contain"
                      />
                    </div>
                  ))}
                </div>
                {canEdit ? (
                  <InlineActionForm
                    action={removeBrandLogoAction.bind(null, brand.id)}
                    submitLabel="Remove logo"
                  />
                ) : null}
              </div>
            ) : (
              <p className="mb-4 text-sm text-muted">
                No logo yet. Content shows the brand name only.
              </p>
            )}
            {canEdit ? (
              <ActionForm
                action={setBrandLogoAction.bind(null, brand.id)}
                submitLabel="Save logo"
                submitVariant="secondary"
              >
                <Field
                  label="Upload a logo"
                  name="file"
                  hint="PNG or SVG with a see-through background works best. Up to 20 MB, or 2 MB for an SVG."
                >
                  <FileInput
                    name="file"
                    accept="image/png,image/svg+xml,image/jpeg,image/webp,image/gif"
                    maxBytes={MAX_UPLOAD_BYTES}
                  />
                </Field>
                {libraryImages.length > 0 ? (
                  <Field label="Or pick one from the library" name="mediaFileId">
                    <select
                      id="mediaFileId"
                      name="mediaFileId"
                      defaultValue=""
                      className={inputClass}
                    >
                      <option value="">Choose a picture</option>
                      {libraryImages.map((file) => (
                        <option key={file.id} value={file.id}>
                          {file.description ?? 'Picture without a name'}
                          {file.width && file.height ? ` (${file.width} × ${file.height})` : ''}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : null}
              </ActionForm>
            ) : null}
          </Card>

          <Card
            title="Fill in from the website"
            description="We read the public pages and suggest colors, fonts and facts. Nothing changes until you agree."
          >
            {canEdit ? (
              <ActionForm
                action={extractBrandFromSiteAction.bind(null, brand.id)}
                submitLabel="Read the website"
                pendingLabel="Reading, this can take a minute…"
              >
                <Field label="Website address" name="url">
                  <input
                    id="url"
                    name="url"
                    type="url"
                    defaultValue={brand.primaryUrl}
                    className={inputClass}
                  />
                </Field>
              </ActionForm>
            ) : (
              <p className="text-sm text-muted">Only Admins can do this.</p>
            )}

            <div className="mt-4 space-y-3 border-t border-border pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Suggestions to check ({pendingSuggestions.length})
              </h3>
              {pendingSuggestions.length === 0 ? (
                <p className="text-xs text-muted">Nothing to check.</p>
              ) : (
                pendingSuggestions.map((s) => (
                  <div key={s.id} className="space-y-2 rounded-md border border-border p-3 text-xs">
                    <div className="font-medium text-fg">{s.payload.sourceUrl}</div>
                    <div className="flex flex-wrap gap-1.5">
                      {s.payload.paletteColors.map((hex) => (
                        <Badge key={hex} tone="muted">
                          {hex}
                        </Badge>
                      ))}
                      {s.payload.fontFamilies.map((f) => (
                        <Badge key={f} tone="default">
                          {f}
                        </Badge>
                      ))}
                    </div>
                    {s.payload.warnings.length > 0 ? (
                      <ul className="space-y-1 text-warn">
                        {s.payload.warnings.map((warning) => (
                          <li key={warning}>{warning}</li>
                        ))}
                      </ul>
                    ) : null}
                    <dl className="space-y-1.5">
                      {suggestedFacts(s.payload).map(([label, value]) => (
                        <div key={label}>
                          <dt className="font-medium text-fg">{label}</dt>
                          <dd className="text-muted">{value}</dd>
                        </div>
                      ))}
                    </dl>
                    {canEdit ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <ActionForm
                          action={applyBrandKitSuggestionAction.bind(null, brand.id, s.id)}
                          submitLabel="Use these"
                        >
                          <label className="flex items-center gap-1.5 text-xs text-muted">
                            <input type="checkbox" name="useExtractedColors" />
                            Also replace the brand colors
                          </label>
                        </ActionForm>
                        <ActionForm
                          action={dismissBrandKitSuggestionAction.bind(null, brand.id, s.id)}
                          submitLabel="Dismiss"
                        >
                          <></>
                        </ActionForm>
                      </div>
                    ) : null}
                  </div>
                ))
              )}
            </div>
          </Card>

          <Card
            title="Colors"
            description="Checked so that text stays easy to read on every background."
          >
            <div className="flex flex-wrap gap-2">
              {snapshot.palette.inputs.map((hex) => (
                <span
                  key={hex}
                  className="inline-flex items-center gap-1.5 rounded border border-border px-2 py-1 text-xs"
                >
                  <span
                    className="inline-block h-3.5 w-3.5 rounded-sm border border-black/15"
                    style={{ backgroundColor: hex }}
                  />
                  {hex}
                </span>
              ))}
            </div>
            {snapshot.palette.adjustments.length > 0 ? (
              <ul className="mt-3 space-y-1 text-xs text-muted">
                {snapshot.palette.adjustments.map((adj, idx) => (
                  <li key={`${adj.role}-${idx}`}>
                    <strong>
                      {adj.scheme}, {adj.role}:
                    </strong>{' '}
                    {adj.originalHex} became {adj.adjustedHex} to stay readable
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-xs text-muted">Your colors are used as they are.</p>
            )}
          </Card>

          <Card
            title="Versions"
            description="Each piece of content keeps the version it was made with."
          >
            {versions.length === 0 ? (
              <EmptyState
                title="No saved versions yet"
                description="Save the brand kit once to create the first one."
              />
            ) : (
              <ul className="space-y-1.5 text-xs">
                {versions.map((v) => (
                  <li
                    key={v.id}
                    className="flex items-center justify-between border-b border-border/60 py-1.5 last:border-0"
                  >
                    <span className="font-medium text-fg">Version {v.version}</span>
                    <span className="text-muted">{v.createdAt.toISOString().slice(0, 10)}</span>
                  </li>
                ))}
              </ul>
            )}
          </Card>
        </div>
      </div>
    </div>
  );
}
