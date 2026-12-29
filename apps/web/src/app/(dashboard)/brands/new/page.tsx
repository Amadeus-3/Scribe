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
        eyebrow="Brands"
        lead="Add a"
        title="brand"
        description="Tell us the name, the website and the colors. You will see right away how the brand looks on content."
        actions={
          <Link href="/brands" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
            Back to brands
          </Link>
        }
      />

      {!canCreate ? (
        <Card title="Permission required">
          <p className="text-sm text-muted">You cannot add brands. Ask an Admin to do it.</p>
        </Card>
      ) : (
        <Card title="About the brand" description="You can change all of this later.">
          <ActionForm
            action={onboardBrandAction}
            submitLabel="Create brand"
            pendingLabel="Creating, this can take a minute…"
          >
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
              <Field label="Website address" name="primaryUrl">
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
              label="Colors"
              name="paletteColors"
              hint="1 to 6 color codes like #2563eb, separated by commas. The first is the main color."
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
                <input
                  id="headingFont"
                  name="headingFont"
                  defaultValue="Inter"
                  className={inputClass}
                />
              </Field>
              <Field label="Body font" name="bodyFont">
                <input id="bodyFont" name="bodyFont" defaultValue="Inter" className={inputClass} />
              </Field>
              <Field label="Languages" name="languages" hint="Codes, like en, fr, ar">
                <input
                  id="languages"
                  name="languages"
                  defaultValue="en, ar"
                  className={inputClass}
                />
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
              <Field
                label="Audience"
                name="audience"
                hint="Who the brand sells to. Everything is written for them."
              >
                <input
                  id="audience"
                  name="audience"
                  required
                  placeholder="People who cycle to work in the city"
                  className={inputClass}
                />
              </Field>
            </div>

            <Field label="What the brand does" name="contextSummary">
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
                <input
                  id="handleInstagram"
                  name="handleInstagram"
                  placeholder="@brand"
                  className={inputClass}
                />
              </Field>
              <Field label="LinkedIn handle" name="handleLinkedin">
                <input
                  id="handleLinkedin"
                  name="handleLinkedin"
                  placeholder="company/brand"
                  className={inputClass}
                />
              </Field>
            </div>

            <label className="flex items-center gap-2 text-xs text-muted">
              <input type="checkbox" name="runExtraction" defaultChecked />
              Also read the website and suggest fonts, colors and facts. You decide what to keep.
            </label>
          </ActionForm>
        </Card>
      )}
    </div>
  );
}
