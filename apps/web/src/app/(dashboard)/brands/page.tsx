import Link from 'next/link';
import { can, listBrands, prisma } from '@scribe/core';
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
import { createBrandAction } from '@/server/actions';

export default async function BrandsPage() {
  const actor = await requireActor();
  const brands = await listBrands(prisma, actor);
  const canCreate = can(actor.role, 'brand.create');

  return (
    <>
      <PageHeader
        eyebrow="Manage"
        lead="Your"
        title="brands"
        description="The brands you make content for, and the sites they publish to."
        actions={
          canCreate ? (
            <Link href="/brands/new" className={buttonClass({ variant: 'primary', size: 'sm' })}>
              Add a brand
            </Link>
          ) : undefined
        }
      />
      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_360px]">
        <Card title="Brands" description="Open a brand to change its settings or see its sites.">
          {brands.length === 0 ? (
            <EmptyState
              title="No brands yet"
              description="Create a brand first, or add a site and a brand will be created for it automatically."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[680px] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted">
                    <th className="pb-2 font-medium">Brand</th>
                    <th className="pb-2 font-medium">Languages</th>
                    <th className="pb-2 font-medium">Timezone</th>
                    <th className="pb-2 font-medium">Sites</th>
                    <th className="pb-2 font-medium">Status</th>
                    <th className="pb-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {brands.map((brand) => (
                    <tr key={brand.id} className="border-b border-border last:border-0">
                      <td className="max-w-[260px] py-3">
                        <Link
                          href={`/brands/${brand.id}`}
                          className="block truncate font-medium text-fg hover:text-accent"
                        >
                          {brand.name}
                        </Link>
                        <div className="mt-0.5 truncate text-xs text-muted">{brand.primaryUrl}</div>
                      </td>
                      <td>
                        <div className="flex flex-wrap gap-1">
                          {brand.languages.map((lang) => (
                            <Badge key={lang} tone="muted">
                              {lang}
                            </Badge>
                          ))}
                        </div>
                      </td>
                      <td className="text-xs text-muted">{brand.timezone}</td>
                      <td className="text-xs tabular-nums text-muted">{brand.siteCount}</td>
                      <td>
                        <StatusBadge status={brand.status} />
                      </td>
                      <td className="text-right">
                        <div className="inline-flex items-center gap-1.5">
                          <Link
                            href={`/brands/${brand.id}/kit`}
                            className={buttonClass({ variant: 'secondary', size: 'sm' })}
                          >
                            Brand kit
                          </Link>
                          <Link
                            href={`/brands/${brand.id}`}
                            className={buttonClass({ variant: 'secondary', size: 'sm' })}
                          >
                            Settings
                          </Link>
                        </div>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        {canCreate ? (
          <Card
            title="Quick add"
            description="Only the basics. Colors, fonts and logo come later, in the brand kit."
          >
            <ActionForm action={createBrandAction} submitLabel="Create brand">
              <Field label="Name" name="name">
                <input id="name" name="name" required className={inputClass} />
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
              <Field
                label="Short name"
                name="slug"
                hint="Optional. Small letters and dashes; made from the name if left blank."
              >
                <input id="slug" name="slug" placeholder="acme-studio" className={inputClass} />
              </Field>
              <Field
                label="Languages"
                name="languages"
                hint="Codes separated by commas, like en, ar"
              >
                <input id="languages" name="languages" defaultValue="en" className={inputClass} />
              </Field>
              <Field label="Timezone" name="timezone">
                <input id="timezone" name="timezone" defaultValue="UTC" className={inputClass} />
              </Field>
            </ActionForm>
          </Card>
        ) : null}
      </div>
    </>
  );
}
