import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, getBrand, listSites, prisma, scopeFor } from '@scribe/core';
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
import { InlineActionForm } from '@/components/inline-action-form';
import { setBrandStatusAction, updateBrandAction } from '@/server/actions';

export default async function BrandDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActor();
  const brand = await getBrand(prisma, actor, id);
  if (!brand) notFound();

  const sites = await listSites(prisma, actor, scopeFor(actor, brand.id));
  const canEdit = can(actor.role, 'brand.update');
  const canArchive = can(actor.role, 'brand.archive');

  return (
    <>
      <PageHeader
        eyebrow="Brand"
        title={brand.name}
        description={brand.primaryUrl}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={brand.status} />
            <Link
              href={`/brands/${brand.id}/kit`}
              className={buttonClass({ variant: 'primary', size: 'sm' })}
            >
              Brand kit
            </Link>
            <Link href="/brands" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              All brands
            </Link>
          </div>
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card title="Brand settings" description="The name, website and languages of this brand.">
          {canEdit ? (
            <ActionForm action={updateBrandAction.bind(null, brand.id)} submitLabel="Save brand">
              <Field label="Name" name="name">
                <input
                  id="name"
                  name="name"
                  required
                  defaultValue={brand.name}
                  className={inputClass}
                />
              </Field>
              <Field label="Website address" name="primaryUrl">
                <input
                  id="primaryUrl"
                  name="primaryUrl"
                  type="url"
                  required
                  defaultValue={brand.primaryUrl}
                  className={inputClass}
                />
              </Field>
              <Field label="Short name" name="slug" hint="Small letters and dashes.">
                <input
                  id="slug"
                  name="slug"
                  required
                  defaultValue={brand.slug}
                  className={inputClass}
                />
              </Field>
              <Field
                label="Languages"
                name="languages"
                hint="Codes separated by commas, like en, ar"
              >
                <input
                  id="languages"
                  name="languages"
                  defaultValue={brand.languages.join(', ')}
                  className={inputClass}
                />
              </Field>
              <Field label="Timezone" name="timezone">
                <input
                  id="timezone"
                  name="timezone"
                  defaultValue={brand.timezone}
                  className={inputClass}
                />
              </Field>
            </ActionForm>
          ) : (
            <dl className="grid gap-3 text-sm sm:grid-cols-2">
              <div>
                <dt className="text-xs text-muted">Short name</dt>
                <dd className="mt-0.5 font-medium">{brand.slug}</dd>
              </div>
              <div>
                <dt className="text-xs text-muted">Timezone</dt>
                <dd className="mt-0.5 font-medium">{brand.timezone}</dd>
              </div>
              <div className="sm:col-span-2">
                <dt className="text-xs text-muted">Languages</dt>
                <dd className="mt-1 flex flex-wrap gap-1">
                  {brand.languages.map((lang) => (
                    <Badge key={lang} tone="muted">
                      {lang}
                    </Badge>
                  ))}
                </dd>
              </div>
            </dl>
          )}

          {canEdit || canArchive ? (
            <div className="mt-6 flex flex-wrap items-center gap-2 border-t border-border pt-4">
              {canEdit && brand.status !== 'ACTIVE' ? (
                <InlineActionForm
                  action={setBrandStatusAction.bind(null, brand.id, 'ACTIVE')}
                  submitLabel="Activate"
                  submitVariant="secondary"
                />
              ) : null}
              {canEdit && brand.status === 'ACTIVE' ? (
                <InlineActionForm
                  action={setBrandStatusAction.bind(null, brand.id, 'PAUSED')}
                  submitLabel="Pause"
                  submitVariant="secondary"
                />
              ) : null}
              {canArchive && brand.status !== 'ARCHIVED' ? (
                <InlineActionForm
                  action={setBrandStatusAction.bind(null, brand.id, 'ARCHIVED')}
                  submitLabel="Archive"
                  submitVariant="danger"
                />
              ) : null}
            </div>
          ) : null}
        </Card>

        <Card
          title="Connected sites"
          description="Where this brand's articles are published."
          actions={
            <Link href="/sites" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              Manage sites
            </Link>
          }
        >
          {sites.length === 0 ? (
            <EmptyState
              title="No sites linked"
              description="Add a site on the Sites page and assign it to this brand."
            />
          ) : (
            <ul className="divide-y divide-border">
              {sites.map((site) => (
                <li
                  key={site.id}
                  className="flex items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"
                >
                  <div className="min-w-0">
                    <Link
                      href={`/sites/${site.id}`}
                      className="block truncate text-sm font-medium text-fg hover:text-accent"
                    >
                      {site.name}
                    </Link>
                    <div className="mt-0.5 truncate text-xs text-muted">{site.baseUrl}</div>
                  </div>
                  <StatusBadge status={site.status} />
                </li>
              ))}
            </ul>
          )}
        </Card>
      </div>
    </>
  );
}
