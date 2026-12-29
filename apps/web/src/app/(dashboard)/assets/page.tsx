import Link from 'next/link';
import { can, getFormatProfile, listAssets, prisma } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { FORMAT_LABELS } from '@/lib/format-labels';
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
import { AutoRefresh } from '@/components/auto-refresh';
import { LanguageOptions } from '@/components/language-options';
import { createQuickAssetAction } from '@/server/actions';

export default async function AssetsPage() {
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);
  const assets = await listAssets(prisma, actor, {}, scope);
  const canCreate = can(actor.role, 'asset.create');

  const working = assets.some((a) => ['QUEUED', 'GENERATING', 'RENDERING'].includes(a.status));

  return (
    <div className="space-y-6">
      {working ? <AutoRefresh /> : null}
      <PageHeader
        eyebrow="Content"
        lead="Social posts"
        title="and decks"
        description={
          activeBrand
            ? `Posts, carousels, stories, decks, and reels for ${activeBrand.name}.`
            : 'Posts, carousels, stories, decks and reels for all your brands.'
        }
      />

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card
          title={`All pieces (${assets.length})`}
          description="Open a piece to edit, review or download it."
        >
          {assets.length === 0 ? (
            <EmptyState
              title="Nothing here yet"
              description="Create a single post, carousel, story, deck, or reel."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[640px] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted">
                    <th className="pb-2 font-medium">Title</th>
                    <th className="pb-2 font-medium">Format</th>
                    <th className="pb-2 font-medium">Shape and language</th>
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
                          {asset.formatProfiles
                            .map((profile) => getFormatProfile(profile)?.label ?? profile)
                            .join(', ')}
                        </div>
                      </td>
                      <td>
                        <Badge tone="default">{FORMAT_LABELS[asset.kind]}</Badge>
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

        <Card
          title="Create one piece"
          description="Give a topic. Plurafold writes and designs it, then sends it to your inbox."
        >
          {canCreate && brands.length > 0 ? (
            <ActionForm action={createQuickAssetAction} submitLabel="Create">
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
              <Field label="Topic" name="title">
                <input
                  id="title"
                  name="title"
                  required
                  placeholder="3 pricing mistakes to fix in Q1"
                  className={inputClass}
                />
              </Field>
              <div className="grid gap-3 sm:grid-cols-2">
                <Field label="Format" name="kind">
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
                    <LanguageOptions />
                  </select>
                </Field>
              </div>
            </ActionForm>
          ) : (
            <p className="text-xs text-muted">
              {canCreate ? 'Add a brand first.' : 'Your role cannot create pieces.'}
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
