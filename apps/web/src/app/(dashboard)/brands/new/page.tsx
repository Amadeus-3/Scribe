import Link from 'next/link';
import { can } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { Card, Field, PageHeader, buttonClass, inputClass } from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { onboardBrandAction } from '@/server/actions';

export default async function OnboardBrandPage() {
  const actor = await requireActor();
  const canCreate = can(actor.role, 'brand.create');

  return (
    <div className="space-y-6">
      <PageHeader
        title="Onboard a brand"
        description="Enter your website, brand name, and palette to generate an AA-safe Brand Kit and live sample media."
        actions={
          <Link href="/brands" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
            Back to brands
          </Link>
        }
      />

      {!canCreate ? (
        <Card title="Permission required">
          <p className="text-sm text-muted">
            Your role cannot create new brands. Ask an Admin to onboard a brand.
          </p>
        </Card>
      ) : (
        <Card
          title="Step 1–5: Identity, Palette, Fonts, Voice & Context"
          description="After creation, you will review your live Brand Check across Post, Carousel, Story, Deck, and Reel."
        >
          <ActionForm action={onboardBrandAction} submitLabel="Create brand & open Brand Kit">
            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Brand name" name="name">
                <input
                  id="name"
                  name="name"
                  required
                  placeholder="Acme Studio"
                  className={inputClass}
                />
              </Field>
              <Field label="Primary website URL" name="primaryUrl">
                <input
                  id="primaryUrl"
                  name="primaryUrl"
                  type="url"
                  required
                  placeholder="https://example.com"
                  className={inputClass}
                />
              </Field>
            </div>

            <Field
              label="Palette hex colors"
              name="paletteColors"
              hint="1 to 6 comma-separated hex codes (first is primary)."
            >
              <input
                id="paletteColors"
                name="paletteColors"
                required
                defaultValue="#2563eb, #0f172a, #f59e0b"
                className={inputClass}
              />
            </Field>

            <div className="grid gap-3 sm:grid-cols-4">
              <Field label="Heading font" name="headingFont">
                <input id="headingFont" name="headingFont" defaultValue="Inter" className={inputClass} />
              </Field>
              <Field label="Body font" name="bodyFont">
                <input id="bodyFont" name="bodyFont" defaultValue="Inter" className={inputClass} />
              </Field>
              <Field label="Languages" name="languages">
                <input id="languages" name="languages" defaultValue="en, ar" className={inputClass} />
              </Field>
              <Field label="Timezone" name="timezone">
                <input id="timezone" name="timezone" defaultValue="UTC" className={inputClass} />
              </Field>
            </div>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Tone of voice" name="tone">
                <input
                  id="tone"
                  name="tone"
                  defaultValue="Clear, authoritative, practical"
                  className={inputClass}
                />
              </Field>
              <Field label="Primary audience" name="audience">
                <input
                  id="audience"
                  name="audience"
                  defaultValue="Product and marketing leaders"
                  className={inputClass}
                />
              </Field>
            </div>

            <Field label="Brand context summary" name="contextSummary">
              <textarea
                id="contextSummary"
                name="contextSummary"
                rows={3}
                placeholder="What your brand builds, who it serves, and key proof points."
                className={inputClass}
              />
            </Field>

            <div className="grid gap-3 sm:grid-cols-2">
              <Field label="Instagram handle" name="handleInstagram">
                <input id="handleInstagram" name="handleInstagram" placeholder="@brand" className={inputClass} />
              </Field>
              <Field label="LinkedIn handle" name="handleLinkedin">
                <input id="handleLinkedin" name="handleLinkedin" placeholder="company/brand" className={inputClass} />
              </Field>
            </div>

            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" name="runExtraction" defaultChecked />
              Run best-effort website extraction into pending BrandKitSuggestions (never auto-applied)
            </label>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
