import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, getCampaign, prisma, scopeFor } from '@scribe/core';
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
import { AutoRefresh } from '@/components/auto-refresh';
import { fanOutCampaignAssetsAction, saveCampaignBriefAction } from '@/server/actions';

export default async function CampaignDetailPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const actor = await requireActor();
  // Not narrowed to the brand picked in the menu: links in the inbox, in emails
  // and on the calendar lead to every brand of the organisation.
  const scope = scopeFor(actor);
  const campaign = await getCampaign(prisma, actor, id, scope);
  if (!campaign) notFound();

  const canEdit = can(actor.role, 'campaign.update');
  const canExport = can(actor.role, 'asset.export');
  const approvedCount = campaign.assets.filter((a) => a.status === 'APPROVED').length;
  const byKind = new Map<string, typeof campaign.assets>();
  for (const asset of campaign.assets) {
    const existing = byKind.get(asset.kind) ?? [];
    existing.push(asset);
    byKind.set(asset.kind, existing);
  }

  const unfinished = campaign.assets.some((a) =>
    ['QUEUED', 'GENERATING', 'RENDERING'].includes(a.status),
  );
  const writingBrief = !campaign.brief && !campaign.lastError;

  return (
    <div className="space-y-6">
      {unfinished || writingBrief ? <AutoRefresh /> : null}
      <PageHeader
        title={campaign.title}
        description={`Source: ${campaign.source} · ${approvedCount}/${campaign.assets.length} approved · Cost $${campaign.costUsd.toFixed(4)}`}
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <StatusBadge status={campaign.status} />
            <Link href="/campaigns" className={buttonClass({ variant: 'secondary', size: 'sm' })}>
              All campaigns
            </Link>
            {canExport && campaign.assets.length > 0 ? (
              <a
                href={`/api/campaigns/${campaign.id}/export`}
                className={buttonClass({ variant: 'primary', size: 'sm' })}
              >
                Download campaign (ZIP)
              </a>
            ) : null}
          </div>
        }
      />

      {campaign.lastError ? (
        <p
          role="alert"
          className="rounded-[4px] border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg"
        >
          {campaign.lastError}
        </p>
      ) : null}

      <div className="grid gap-4 lg:grid-cols-[380px_1fr]">
        <Card
          title="Shared Campaign Brief"
          description="All formats read from this brief. Each asset still requires individual human approval."
        >
          {canEdit ? (
            <div className="space-y-4" key={campaign.brief ? 'written' : 'empty'}>
              {writingBrief ? (
                <p role="status" className="text-xs text-muted">
                  Scribe is writing this brief. You can also write it yourself.
                </p>
              ) : null}
              <ActionForm
                action={saveCampaignBriefAction.bind(null, campaign.id)}
                submitLabel="Save brief"
              >
                <Field label="Topic" name="topic">
                  <input
                    id="topic"
                    name="topic"
                    required
                    defaultValue={campaign.brief?.topic ?? campaign.title}
                    className={inputClass}
                  />
                </Field>
                <Field label="Angle" name="angle">
                  <input
                    id="angle"
                    name="angle"
                    required
                    defaultValue={campaign.brief?.angle ?? 'Practical playbook'}
                    className={inputClass}
                  />
                </Field>
                <Field label="Audience" name="audience">
                  <input
                    id="audience"
                    name="audience"
                    required
                    defaultValue={campaign.brief?.audience ?? 'Decision-makers'}
                    className={inputClass}
                  />
                </Field>
                <Field label="Core message" name="coreMessage">
                  <input
                    id="coreMessage"
                    name="coreMessage"
                    required
                    defaultValue={campaign.brief?.coreMessage ?? campaign.title}
                    className={inputClass}
                  />
                </Field>
                <Field label="Key points (one per line)" name="keyPoints">
                  <textarea
                    id="keyPoints"
                    name="keyPoints"
                    rows={4}
                    defaultValue={(campaign.brief?.keyPoints ?? []).join('\n')}
                    className={inputClass}
                  />
                </Field>
                <Field label="CTA" name="ctaText">
                  <input
                    id="ctaText"
                    name="ctaText"
                    defaultValue={campaign.brief?.cta.text ?? 'Learn more'}
                    className={inputClass}
                  />
                </Field>
              </ActionForm>

              <div className="border-t border-border pt-3">
                <ActionForm
                  action={fanOutCampaignAssetsAction.bind(null, campaign.id)}
                  submitLabel="Create missing assets"
                  submitVariant="secondary"
                >
                  <p className="text-xs text-muted">
                    Creates and writes whatever the plan still needs. Assets you already have stay
                    as they are.
                  </p>
                </ActionForm>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">Read-only view.</p>
          )}
        </Card>

        <div className="space-y-4">
          <Card
            title={`Format Columns (${campaign.assets.length} assets)`}
            description="Open each asset to edit slides/captions, verify QA, and approve individually. Bulk approval is intentionally omitted."
          >
            {campaign.assets.length === 0 ? (
              <EmptyState
                title="No assets generated yet"
                description="They appear here as Scribe writes them."
              />
            ) : (
              <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {[...byKind.entries()].map(([kind, items]) => (
                  <div
                    key={kind}
                    className="space-y-2 rounded-[4px] border border-border bg-bg p-3"
                  >
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <Badge tone="default">{kind}</Badge>
                      <span className="font-mono text-[11px] text-muted">
                        {items.length} item(s)
                      </span>
                    </div>
                    <ul className="space-y-2">
                      {items.map((item) => (
                        <li
                          key={item.id}
                          className="rounded-[4px] border border-border bg-panel p-2.5 text-xs"
                        >
                          <div className="font-medium text-fg">{item.title}</div>
                          <div className="mt-1 flex flex-wrap items-center justify-between gap-2">
                            <StatusBadge status={item.status} />
                            <Link
                              href={`/assets/${item.id}`}
                              className={buttonClass({ variant: 'secondary', size: 'sm' })}
                            >
                              Review
                            </Link>
                          </div>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </Card>

          {campaign.articles.length > 0 ? (
            <Card title="Linked Articles">
              <ul className="space-y-2 text-xs">
                {campaign.articles.map((art) => (
                  <li
                    key={art.id}
                    className="flex items-center justify-between border-b border-border/60 py-1.5 last:border-0"
                  >
                    <Link
                      href={`/articles/${art.id}`}
                      className="font-medium text-fg hover:text-accent"
                    >
                      {art.title ?? 'Untitled article'}
                    </Link>
                    <StatusBadge status={art.status} />
                  </li>
                ))}
              </ul>
            </Card>
          ) : null}
        </div>
      </div>
    </div>
  );
}
