import Link from 'next/link';
import { notFound } from 'next/navigation';
import {
  can,
  getBrand,
  getOrDefaultBrandKitSnapshot,
  listBrandKitSuggestions,
  listBrandKitVersions,
  prisma,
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
import {
  applyBrandKitSuggestionAction,
  dismissBrandKitSuggestionAction,
  extractBrandFromSiteAction,
  saveBrandKitAction,
} from '@/server/actions';

export default async function BrandKitPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const actor = await requireActor();
  const brand = await getBrand(prisma, actor, id);
  if (!brand) notFound();

  const [snapshot, versions, suggestions] = await Promise.all([
    getOrDefaultBrandKitSnapshot(prisma, actor, brand.id, {
      organizationId: brand.organizationId,
      brandId: brand.id,
    }),
    listBrandKitVersions(prisma, actor, brand.id, {
      organizationId: brand.organizationId,
      brandId: brand.id,
    }),
    listBrandKitSuggestions(prisma, actor, brand.id, {
      organizationId: brand.organizationId,
      brandId: brand.id,
    }),
  ]);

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
        title={`${brand.name} — Brand Kit`}
        description={`Version v${snapshot.version} · Palette contrast verified · Context pack ready`}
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

      <Card
        title="Live Brand Check"
        description="Deterministic @scribe/templates previews rendered directly from your Brand Kit tokens."
      >
        <BrandCheckPreview brand={templateBrand} languages={brand.languages} />
      </Card>

      <div className="grid gap-4 lg:grid-cols-[1.2fr_0.8fr]">
        <Card
          title="Edit Brand Kit"
          description="Every save writes an immutable BrandKitVersion and audits the change."
        >
          {canEdit ? (
            <ActionForm
              action={saveBrandKitAction.bind(null, brand.id)}
              submitLabel="Save Brand Kit"
            >
              <Field
                label="Palette hex colors"
                name="paletteColors"
                hint="1 to 6 comma-separated hex codes (first is primary). WCAG AA contrast is enforced automatically."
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
                <Field label="Emoji policy" name="emojiPolicy">
                  <select
                    id="emojiPolicy"
                    name="emojiPolicy"
                    defaultValue={snapshot.voice.emojiPolicy}
                    className={inputClass}
                  >
                    <option value="none">None</option>
                    <option value="sparing">Sparing</option>
                    <option value="expressive">Expressive</option>
                  </select>
                </Field>
                <Field label="Imagery style" name="imageryStyle">
                  <select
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
                <Field label="Corner radius (px)" name="cornerRadiusPx">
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
                <Field label="Default CTA" name="defaultCta">
                  <input
                    id="defaultCta"
                    name="defaultCta"
                    defaultValue={snapshot.voice.defaultCta}
                    className={inputClass}
                  />
                </Field>
              </div>

              <Field
                label="Brand context summary"
                name="contextSummary"
                hint="What this brand does, for whom, and why it matters (fed into every brief & spec)."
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
                hint="One per line: Claim | https://source-url (only approved facts may be cited)."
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
                <Field label="Differentiators (one per line)" name="differentiators">
                  <textarea
                    id="differentiators"
                    name="differentiators"
                    rows={3}
                    defaultValue={snapshot.context.differentiators.join('\n')}
                    className={inputClass}
                  />
                </Field>
                <Field
                  label="Restricted claims (one per line)"
                  name="restrictedClaims"
                  hint="Medical, financial, or legal phrases blocked by QA."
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
                <Field label="Banned phrases (comma/line)" name="bannedPhrases">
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

              <Field label="Image style suffix" name="promptSuffix">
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
                <Field label="Link-in-bio policy" name="linkInBioPolicy">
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
            <p className="text-sm text-muted">
              Only Editors and Admins can modify the Brand Kit.
            </p>
          )}
        </Card>

        <div className="space-y-4">
          <Card
            title="Website Extraction"
            description="SSRF-safe crawl creating a pending BrandKitSuggestion. Nothing applies until you confirm."
          >
            {canEdit ? (
              <ActionForm
                action={extractBrandFromSiteAction.bind(null, brand.id)}
                submitLabel="Extract from site"
              >
                <Field label="Public URL" name="url">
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
              <p className="text-sm text-muted">Read-only access.</p>
            )}

            <div className="mt-4 space-y-3 border-t border-border pt-4">
              <h3 className="text-xs font-semibold uppercase tracking-wide text-muted">
                Pending suggestions ({pendingSuggestions.length})
              </h3>
              {pendingSuggestions.length === 0 ? (
                <p className="text-xs text-muted">No pending extraction suggestions.</p>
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
                    {s.payload.context.summary ? (
                      <p className="text-muted">{s.payload.context.summary}</p>
                    ) : null}
                    {canEdit ? (
                      <div className="flex flex-wrap gap-2 pt-1">
                        <ActionForm
                          action={applyBrandKitSuggestionAction.bind(null, brand.id, s.id)}
                          submitLabel="Apply suggestion"
                        >
                          <label className="flex items-center gap-1.5 text-xs text-muted">
                            <input type="checkbox" name="useExtractedColors" />
                            Replace palette with extracted hex colors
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
            title="Palette & Contrast Report"
            description="Pre-derived OKLCH color schemes tested against WCAG AA."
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
                    <strong>{adj.scheme}.{adj.role}:</strong> {adj.originalHex} → {adj.adjustedHex} ({adj.reason})
                  </li>
                ))}
              </ul>
            ) : (
              <p className="mt-3 text-xs text-muted">
                All color schemes pass AA without hue adjustments.
              </p>
            )}
          </Card>

          <Card title="Version History" description="Immutable snapshots used by asset renders.">
            {versions.length === 0 ? (
              <EmptyState
                title="No saved versions yet"
                description="Save the Brand Kit once to snapshot v1."
              />
            ) : (
              <ul className="space-y-1.5 text-xs">
                {versions.map((v) => (
                  <li key={v.id} className="flex items-center justify-between border-b border-border/60 py-1.5 last:border-0">
                    <span className="font-medium text-fg">v{v.version}</span>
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
