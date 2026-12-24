import Link from 'next/link';
import { prisma, listSites, can } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { STUDIO_ENABLED } from '@/lib/features';
import { getActiveBrandContext } from '@/lib/brand-context';
import {
  Badge,
  Card,
  EmptyState,
  Field,
  PageHeader,
  StatusBadge,
  StepList,
  buttonClass,
  inputClass,
} from '@/components/ui';
import { ActionForm } from '@/components/action-form';
import { createSiteAction } from '@/server/actions';

export default async function SitesPage() {
  const actor = await requireActor();
  const { brands, activeBrand, activeBrandId, scope } = await getActiveBrandContext(actor);
  const sites = await listSites(prisma, actor, scope);
  const canCreate = can(actor.role, 'site.create');

  return (
    <>
      <PageHeader
        title="Sites"
        description={
          activeBrand
            ? `Sites belonging to ${activeBrand.name}.`
            : 'Configure each blog once, then generate and publish articles from its site page.'
        }
      />
      <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
        <Card
          title="Connected blogs"
          description="Open a site to edit its style guide, CMS mapping, keywords, and drafts."
        >
          {sites.length === 0 ? (
            <EmptyState
              title="No sites connected"
              description="Add the blog URL and CMS type first. Credentials and field mapping are configured on the next screen."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[480px] text-sm">
                <thead>
                  <tr className="border-b border-border text-left font-mono text-[11px] uppercase tracking-[0.06em] text-muted">
                    <th className="pb-2.5 font-medium">Site</th>
                    <th className="pb-2.5 font-medium">CMS</th>
                    <th className="pb-2.5 font-medium">State</th>
                    <th className="pb-2.5 font-medium">Credentials</th>
                    <th className="pb-2.5 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {sites.map((s) => (
                    <tr key={s.id} className="border-t border-panel-2">
                      <td className="max-w-[260px] py-3">
                        <Link
                          href={`/sites/${s.id}`}
                          className="block truncate font-bold text-fg no-underline hover:text-accent"
                        >
                          {s.name}
                        </Link>
                        <div className="mt-0.5 truncate font-mono text-[11px] text-muted">
                          {s.baseUrl}
                        </div>
                      </td>
                      <td>
                        <Badge tone="muted">{s.cmsType}</Badge>
                      </td>
                      <td>
                        <StatusBadge status={s.status} />
                      </td>
                      <td>
                        {s.cmsType === 'WORDPRESS' ? (
                          <Badge tone="warn">can&apos;t publish yet</Badge>
                        ) : s.hasCredentials ? (
                          <Badge tone="ok">configured</Badge>
                        ) : (
                          <Badge tone="warn">missing</Badge>
                        )}
                      </td>
                      <td className="text-right">
                        <Link
                          href={`/sites/${s.id}`}
                          className={buttonClass({ variant: 'secondary', size: 'sm' })}
                        >
                          Open
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <div className="grid content-start gap-4">
          <Card title="Site workflow">
            <StepList
              steps={[
                {
                  label: 'Add blog',
                  description: 'Name, public URL, CMS type.',
                  done: sites.length > 0,
                },
                { label: 'Connect CMS', description: 'Save the Strapi token and article fields.' },
                { label: 'Save style guide', description: 'Let AI suggest context, then edit it.' },
                { label: 'Generate draft', description: 'Pick a keyword and review the result.' },
              ]}
            />
          </Card>

          {canCreate ? (
            <Card
              title="Add a site"
              description="Just the basics here. You'll connect CMS credentials, write the style guide, and add keywords on the site's page next."
            >
              <ActionForm action={createSiteAction} submitLabel="Create site">
                {STUDIO_ENABLED || brands.length > 1 ? (
                  <Field
                    label="Brand"
                    name="brandId"
                    hint="Optional — leave blank to create a matching brand automatically."
                  >
                    <select
                      id="brandId"
                      name="brandId"
                      defaultValue={activeBrandId ?? ''}
                      className={inputClass}
                    >
                      <option value="">Auto-create brand for this site</option>
                      {brands.map((brand) => (
                        <option key={brand.id} value={brand.id}>
                          {brand.name}
                        </option>
                      ))}
                    </select>
                  </Field>
                ) : null}
                <Field label="Name" name="name">
                  <input id="name" name="name" required className={inputClass} />
                </Field>
                <Field label="Public website URL" name="baseUrl">
                  <input
                    id="baseUrl"
                    name="baseUrl"
                    type="url"
                    required
                    placeholder="https://blog.example.com"
                    className={inputClass}
                  />
                </Field>
                <Field
                  label="Post URL path prefix"
                  name="articlePathPrefix"
                  hint="Optional, e.g. /blog. Where your posts live; leave blank for the site root. Used for correct internal links."
                >
                  <input
                    id="articlePathPrefix"
                    name="articlePathPrefix"
                    placeholder="/blog"
                    className={inputClass}
                  />
                </Field>
                <Field label="Article CMS" name="cmsType">
                  <select id="cmsType" name="cmsType" defaultValue="STRAPI" className={inputClass}>
                    <option value="STRAPI">Strapi</option>
                    <option value="WORDPRESS" disabled>
                      WordPress (coming later)
                    </option>
                  </select>
                </Field>
                <Field label="Default author" name="defaultAuthor" hint="Optional CMS author">
                  <input id="defaultAuthor" name="defaultAuthor" className={inputClass} />
                </Field>
              </ActionForm>
            </Card>
          ) : null}
        </div>
      </div>
    </>
  );
}
