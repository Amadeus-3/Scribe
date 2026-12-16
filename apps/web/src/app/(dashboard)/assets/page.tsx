import Link from 'next/link';
import { can, listAssets, listFormatProfiles, prisma } from '@scribe/core';
import { listTemplates } from '@scribe/templates';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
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
import { createQuickAssetAction } from '@/server/actions';

export default async function AssetsPage() {
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);
  const assets = await listAssets(prisma, actor, {}, scope);
  const canCreate = can(actor.role, 'asset.create');
  const templates = listTemplates();
  const profiles = listFormatProfiles();

  return (
    <div className="space-y-6">
      <PageHeader
        title="Media Assets"
        description={
          activeBrand
            ? `Posts, carousels, stories, decks, and reels for ${activeBrand.name}.`
            : 'All social and presentation deliverables across brands.'
        }
      />

      <div className="grid gap-4 lg:grid-cols-[1.2fr_380px]">
        <Card title={`Assets (${assets.length})`} description="Review, edit specs, or export approved deliverables.">
          {assets.length === 0 ? (
            <EmptyState
              title="No assets yet"
              description="Use Quick Create to craft a single post, carousel, story, deck, or reel."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted">
                    <th className="pb-2 font-medium">Title</th>
                    <th className="pb-2 font-medium">Kind</th>
                    <th className="pb-2 font-medium">Ratio / Lang</th>
                    <th className="pb-2 font-medium">Status</th>
                    <th className="pb-2 font-medium">Version</th>
                    <th className="pb-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {assets.map((asset) => (
                    <tr key={asset.id} className="border-b border-border last:border-0">
                      <td className="py-3">
                        <Link
                          href={`/assets/${asset.id}`}
                          className="font-medium text-fg hover:text-accent"
                        >
                          {asset.title}
                        </Link>
                        <div className="text-xs text-muted">
                          {asset.formatProfiles.join(', ') || 'custom'}
                        </div>
                      </td>
                      <td>
                        <Badge tone="default">{asset.kind}</Badge>
                      </td>
                      <td className="text-xs text-muted">
                        {asset.aspectRatio} · {asset.language.toUpperCase()}
                      </td>
                      <td>
                        <StatusBadge status={asset.status} />
                      </td>
                      <td className="text-xs tabular-nums text-muted">v{asset.currentVersion}</td>
                      <td className="text-right">
                        <Link
                          href={`/assets/${asset.id}`}
                          className={buttonClass({ variant: 'secondary', size: 'sm' })}
                        >
                          Open Studio
                        </Link>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>

        <Card
          title="Quick Create Asset"
          description="Create a single deliverable without a campaign and preview immediately."
        >
          {canCreate && brands.length > 0 ? (
            <ActionForm action={createQuickAssetAction} submitLabel="Create asset draft">
              <Field label="Brand" name="brandId">
                <select
                  id="brandId"
                  name="brandId"
                  required
                  defaultValue={activeBrand?.id ?? brands[0]?.id ?? ''}
                  className={inputClass}
                >
                  {brands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="Title / Topic" name="title">
                <input
                  id="title"
                  name="title"
                  required
                  placeholder="3 pricing mistakes to fix in Q1"
                  className={inputClass}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Kind" name="kind">
                  <select id="kind" name="kind" defaultValue="CAROUSEL" className={inputClass}>
                    <option value="POST">Post</option>
                    <option value="CAROUSEL">Carousel</option>
                    <option value="STORY">Story</option>
                    <option value="SLIDES">Slide Deck</option>
                    <option value="REEL">Reel</option>
                  </select>
                </Field>
                <Field label="Language" name="language">
                  <select id="language" name="language" defaultValue="en" className={inputClass}>
                    <option value="en">English (LTR)</option>
                    <option value="ar">Arabic (RTL)</option>
                  </select>
                </Field>
              </div>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Template" name="templateId">
                  <select id="templateId" name="templateId" className={inputClass}>
                    {templates.map((tpl) => (
                      <option key={tpl.id} value={tpl.id}>
                        {tpl.kind}: {tpl.name}
                      </option>
                    ))}
                  </select>
                </Field>
                <Field label="Aspect ratio" name="aspectRatio">
                  <select id="aspectRatio" name="aspectRatio" defaultValue="4:5" className={inputClass}>
                    <option value="4:5">4:5 (Feed / Doc)</option>
                    <option value="1:1">1:1 (Square)</option>
                    <option value="9:16">9:16 (Story / Reel)</option>
                    <option value="16:9">16:9 (Slides / X)</option>
                  </select>
                </Field>
              </div>
              <div>
                <div className="mb-1.5 text-xs font-medium text-fg">Target platform profiles</div>
                <div className="grid max-h-36 gap-1.5 overflow-y-auto rounded border border-border p-2 text-xs">
                  {profiles.map((p) => (
                    <label key={p.id} className="flex items-center gap-2 text-muted">
                      <input
                        type="checkbox"
                        name="formatProfiles"
                        value={p.id}
                        defaultChecked={p.id === 'instagram_carousel'}
                      />
                      <span>
                        {p.label} ({p.canvas.width}x{p.canvas.height})
                      </span>
                    </label>
                  ))}
                </div>
              </div>
            </ActionForm>
          ) : (
            <p className="text-xs text-muted">Onboard a brand first or check permissions.</p>
          )}
        </Card>
      </div>
    </div>
  );
}
