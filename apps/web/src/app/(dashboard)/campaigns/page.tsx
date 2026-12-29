import Link from 'next/link';
import {
  AssetKind,
  can,
  listCampaignIdeas,
  listCampaigns,
  listFormatProfiles,
  prisma,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { CAMPAIGN_SOURCE_LABELS } from '@/lib/format-labels';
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
import { CampaignIdeaCard } from '@/components/campaign-idea-card';
import { LanguageOptions } from '@/components/language-options';
import { createCampaignAction } from '@/server/actions';
import { suggestCampaignIdeasAction } from '@/server/campaign-idea-actions';

export default async function CampaignsPage() {
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);
  const campaigns = await listCampaigns(prisma, actor, {}, scope);
  const canCreate = can(actor.role, 'campaign.create');
  const ideas = canCreate ? await listCampaignIdeas(prisma, actor, scope) : [];
  // The page only shows the active brand's ideas, so only that brand can be asked
  // about: paid ideas for another one would be saved out of sight.
  const ideaBrands = activeBrand ? [activeBrand] : brands;
  // A sent form starts over, so it starts on the brand last asked about: “Suggest
  // more” must not go to another one.
  const ideaBrandId = ideas[0]?.brandId ?? ideaBrands[0]?.id ?? '';
  const channels = Object.fromEntries(
    Object.values(AssetKind).map((kind) => [
      kind,
      listFormatProfiles(kind).map(({ id, label }) => ({ id, label })),
    ]),
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Content"
        lead="Your"
        title="campaigns"
        description={
          activeBrand
            ? `One brief feeding posts, carousels, stories, decks, and reels for ${activeBrand.name}.`
            : 'One brief feeding posts, carousels, stories, decks and reels, for all your brands.'
        }
      />

      {canCreate && brands.length > 0 ? (
        <Card
          title="Suggest campaigns"
          description="Plurafold reads the brand kit, the site and past work, then proposes three campaigns. Nothing is made until you create one."
        >
          <ActionForm
            action={suggestCampaignIdeasAction}
            submitLabel={ideas.length > 0 ? 'Suggest more' : 'Suggest campaigns'}
            pendingLabel="Thinking, about a minute…"
            submitVariant={ideas.length > 0 ? 'secondary' : 'primary'}
          >
            <div className="grid items-start gap-3.5 md:grid-cols-[minmax(0,1fr)_minmax(0,2fr)_minmax(0,190px)]">
              <Field label="Brand" name="idea-brand">
                <select
                  key={ideaBrandId}
                  id="idea-brand"
                  name="brandId"
                  required
                  defaultValue={ideaBrandId}
                  className={inputClass}
                >
                  {ideaBrands.map((b) => (
                    <option key={b.id} value={b.id}>
                      {b.name}
                    </option>
                  ))}
                </select>
              </Field>
              <Field label="What do you want from it? (optional)" name="idea-goal">
                <input
                  id="idea-goal"
                  name="goal"
                  maxLength={1000}
                  placeholder="Fill the September course"
                  className={inputClass}
                />
              </Field>
              <Field label="Language" name="idea-language">
                <select id="idea-language" name="language" className={inputClass}>
                  <option value="">The brand’s own</option>
                  <LanguageOptions />
                </select>
              </Field>
            </div>
          </ActionForm>
        </Card>
      ) : null}

      {ideas.length > 0 ? (
        <section aria-labelledby="ideas-heading" className="space-y-4">
          <h2
            id="ideas-heading"
            tabIndex={-1}
            className="text-xl font-semibold tracking-[-0.03em] text-fg"
          >
            Ideas to choose from ({ideas.length})
          </h2>
          {ideas.map((idea) => (
            <CampaignIdeaCard
              key={idea.id}
              idea={idea}
              channels={channels}
              showBrand={!activeBrand && brands.length > 1}
            />
          ))}
        </section>
      ) : null}

      <div className="grid gap-4 xl:grid-cols-[minmax(0,1fr)_380px]">
        <Card
          title={`Campaigns (${campaigns.length})`}
          description="Every piece in a campaign is reviewed on its own."
        >
          {campaigns.length === 0 ? (
            <EmptyState
              title="No campaigns yet"
              description="Ask for ideas above, give a topic yourself, or start from a published article."
            />
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full min-w-[620px] text-sm">
                <thead>
                  <tr className="border-b border-border text-left text-xs text-muted">
                    <th className="pb-2 font-medium">Campaign</th>
                    <th className="pb-2 font-medium">Made from</th>
                    <th className="pb-2 font-medium">Pieces</th>
                    <th className="pb-2 font-medium">Status</th>
                    <th className="pb-2 font-medium">Cost</th>
                    <th className="pb-2 text-right font-medium">Action</th>
                  </tr>
                </thead>
                <tbody>
                  {campaigns.map((c) => (
                    <tr key={c.id} className="border-b border-border last:border-0">
                      <td className="py-3">
                        <Link
                          href={`/campaigns/${c.id}`}
                          className="font-medium text-fg hover:text-accent"
                        >
                          {c.title}
                        </Link>
                      </td>
                      <td>
                        <Badge tone="muted">{CAMPAIGN_SOURCE_LABELS[c.source]}</Badge>
                      </td>
                      <td className="text-xs tabular-nums text-muted">{c.assetCount}</td>
                      <td>
                        <StatusBadge status={c.status} />
                      </td>
                      <td className="text-xs tabular-nums text-muted">${c.costUsd.toFixed(4)}</td>
                      <td className="text-right">
                        <Link
                          href={`/campaigns/${c.id}`}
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
          title="Create it yourself"
          description="Give a topic and how many of each format. Plurafold writes the brief and the content."
        >
          {canCreate && brands.length > 0 ? (
            <ActionForm
              action={createCampaignAction}
              submitLabel="Create campaign"
              submitVariant="secondary"
            >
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
              <Field label="Campaign title / topic" name="title">
                <input
                  id="title"
                  name="title"
                  required
                  placeholder="B2B SaaS Pricing Playbook"
                  className={inputClass}
                />
              </Field>
              <Field label="What should it say? (optional)" name="notes">
                <textarea
                  id="notes"
                  name="notes"
                  rows={4}
                  maxLength={2000}
                  placeholder="Offers, dates, points the client wants to make, things to avoid."
                  className={inputClass}
                />
              </Field>
              <div className="grid gap-2 sm:grid-cols-3">
                <Field label="Posts" name="postCount">
                  <input
                    id="postCount"
                    name="postCount"
                    type="number"
                    min={0}
                    max={10}
                    defaultValue={2}
                    className={inputClass}
                  />
                </Field>
                <Field label="Carousels" name="carouselCount">
                  <input
                    id="carouselCount"
                    name="carouselCount"
                    type="number"
                    min={0}
                    max={5}
                    defaultValue={1}
                    className={inputClass}
                  />
                </Field>
                <Field label="Stories" name="storyCount">
                  <input
                    id="storyCount"
                    name="storyCount"
                    type="number"
                    min={0}
                    max={5}
                    defaultValue={1}
                    className={inputClass}
                  />
                </Field>
                <Field label="Decks" name="slidesCount">
                  <input
                    id="slidesCount"
                    name="slidesCount"
                    type="number"
                    min={0}
                    max={3}
                    defaultValue={0}
                    className={inputClass}
                  />
                </Field>
                <Field label="Reels" name="reelCount">
                  <input
                    id="reelCount"
                    name="reelCount"
                    type="number"
                    min={0}
                    max={3}
                    defaultValue={1}
                    className={inputClass}
                  />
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
              {canCreate ? 'Add a brand first.' : 'Your role cannot create campaigns.'}
            </p>
          )}
        </Card>
      </div>
    </div>
  );
}
