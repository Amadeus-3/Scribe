import Link from 'next/link';
import { notFound } from 'next/navigation';
import { can, getCampaign, prisma, scopeFor } from '@scribe/core';
import { requireActor } from '@/lib/session';
import { CAMPAIGN_SOURCE_LABELS, FORMAT_LABELS } from '@/lib/format-labels';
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
import { GenerateKeywordButton } from '@/components/generate-keyword-button';
import {
  fanOutCampaignAssetsAction,
  generateFromKeywordAction,
  saveCampaignBriefAction,
} from '@/server/actions';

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
  const byKind = new Map<keyof typeof FORMAT_LABELS, typeof campaign.assets>();
  for (const asset of campaign.assets) {
    const existing = byKind.get(asset.kind) ?? [];
    existing.push(asset);
    byKind.set(asset.kind, existing);
  }

  const canWriteArticles = can(actor.role, 'article.create');
  const articleCount = campaign.articles.length + campaign.waitingArticles.length;
  const unfinished =
    campaign.assets.some((a) => ['QUEUED', 'GENERATING', 'RENDERING'].includes(a.status)) ||
    campaign.waitingArticles.some(({ status }) => status === 'IN_PROGRESS');
  const writingBrief = !campaign.brief && !campaign.lastError;

  return (
    <div className="space-y-6">
      {unfinished || writingBrief ? <AutoRefresh /> : null}
      <PageHeader
        eyebrow="Campaign"
        title={campaign.title}
        description={`Made from: ${CAMPAIGN_SOURCE_LABELS[campaign.source]} · ${approvedCount}/${campaign.assets.length} approved · Cost $${campaign.costUsd.toFixed(4)}`}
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
          className="rounded-xl border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg"
        >
          {campaign.lastError}
        </p>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[380px_minmax(0,1fr)]">
        <Card title="Campaign brief" description="Every piece is written from this brief.">
          {canEdit ? (
            <div className="space-y-4" key={campaign.brief ? 'written' : 'empty'}>
              {writingBrief ? (
                <p role="status" className="text-xs text-muted">
                  Plurafold is writing this brief. You can also write it yourself.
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
                <Field label="Call to action" name="ctaText">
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
                  submitLabel="Create missing pieces"
                  submitVariant="secondary"
                >
                  <p className="text-xs text-muted">
                    Creates and writes whatever the plan still needs. Pieces you already have stay
                    as they are.
                  </p>
                </ActionForm>
              </div>
            </div>
          ) : (
            <p className="text-xs text-muted">Your role cannot edit this brief.</p>
          )}
        </Card>

        <div className="space-y-4">
          <Card
            title={`Pieces (${campaign.assets.length})`}
            description="Open a piece to edit, check and approve it. Each one is approved on its own."
          >
            {campaign.assets.length === 0 ? (
              <EmptyState
                title="No pieces yet"
                description="They appear here as Plurafold writes them."
              />
            ) : (
              <div className="grid gap-4 md:grid-cols-2 2xl:grid-cols-3">
                {[...byKind.entries()].map(([kind, items]) => (
                  <div key={kind} className="space-y-2 rounded-xl border border-border bg-bg p-3">
                    <div className="flex flex-wrap items-center justify-between gap-1">
                      <Badge tone="default">{FORMAT_LABELS[kind]}</Badge>
                      <span className="font-mono text-[11px] text-muted">
                        {items.length} {items.length === 1 ? 'piece' : 'pieces'}
                      </span>
                    </div>
                    <ul className="space-y-2">
                      {items.map((item) => (
                        <li
                          key={item.id}
                          className="studio-surface border border-border bg-panel p-2.5 text-xs"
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

          {articleCount > 0 ? (
            <Card title={`Articles (${articleCount})`}>
              <ul className="divide-y divide-border text-sm">
                {campaign.articles.map((art) => (
                  <li
                    key={art.id}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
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
                {campaign.waitingArticles.map(({ id: keywordId, term, status, siteId }) => (
                  <li
                    key={keywordId}
                    className="flex flex-wrap items-center justify-between gap-2 py-2"
                  >
                    <span className="font-medium text-fg">{term}</span>
                    {status === 'IN_PROGRESS' ? (
                      <Badge>being written</Badge>
                    ) : (
                      <span className="flex flex-wrap items-center gap-2">
                        <Badge tone="warn">not written</Badge>
                        {canWriteArticles ? (
                          <GenerateKeywordButton
                            action={generateFromKeywordAction}
                            siteId={siteId}
                            keywordId={keywordId}
                          />
                        ) : null}
                      </span>
                    )}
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
