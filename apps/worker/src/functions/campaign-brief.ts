import { NonRetriableError } from 'inngest';
import {
  BudgetExceededError,
  CampaignRequestedDataSchema,
  PIPELINE_EVENTS,
  systemActorFor,
  ensureCampaignBrief,
  fanOutCampaignAssets,
  getOpenRouterApiKey,
  markCampaignFailed,
  prisma,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { eventTenant, eventTenantForFailure, tenantScope } from './tenant';

export const CAMPAIGN_BRIEF_CONFIG = {
  id: 'campaign-brief',
  retries: 1 as const,
  concurrency: [{ key: 'event.data.brandId', limit: 1 }] as [{ key: string; limit: number }],
};

/**
 * Start a campaign: write its brief if nobody has, create the planned assets,
 * and ask for each one to be written. Safe to run twice: the brief is only
 * written when missing and only missing assets are created.
 *
 * Runs as the system actor of the campaign's organisation, read from the
 * database; a payload naming another organisation or brand stops the run.
 */
export const campaignBriefFn = inngest.createFunction(
  {
    ...CAMPAIGN_BRIEF_CONFIG,
    onFailure: async ({ event, error }) => {
      const inner = CampaignRequestedDataSchema.safeParse(event.data.event?.data);
      if (!inner.success) return;
      const tenant = await eventTenantForFailure(
        prisma,
        { kind: 'campaign', id: inner.data.campaignId },
        { organizationId: inner.data.organizationId, brandId: inner.data.brandId },
      );
      if (!tenant) return;
      await markCampaignFailed(
        prisma,
        systemActorFor(tenant.organizationId),
        inner.data.campaignId,
        error.message,
        tenantScope(tenant),
      );
    },
  },
  { event: PIPELINE_EVENTS.campaignRequested },
  async ({ event, step }) => {
    const payload = CampaignRequestedDataSchema.parse(event.data);
    const tenant = await step.run('resolve-tenant', async () => {
      const found = await eventTenant(
        prisma,
        { kind: 'campaign', id: payload.campaignId },
        { organizationId: payload.organizationId, brandId: payload.brandId },
      );
      if (!found) throw new NonRetriableError('Campaign not found.');
      return found;
    });
    const actor = systemActorFor(tenant.organizationId);
    const scope = tenantScope(tenant);

    await step.run('write-brief', async () => {
      const openRouterApiKey = await getOpenRouterApiKey(prisma, actor);
      if (!openRouterApiKey) {
        throw new NonRetriableError('Save an OpenRouter API key in Settings first.');
      }
      try {
        return await ensureCampaignBrief(
          prisma,
          actor,
          payload.campaignId,
          { openRouterApiKey },
          scope,
        );
      } catch (e) {
        // The budget will not change inside a retry backoff.
        if (e instanceof BudgetExceededError) throw new NonRetriableError(e.message, { cause: e });
        throw e;
      }
    });

    const fanOut = await step.run('create-assets', () =>
      fanOutCampaignAssets(prisma, actor, payload.campaignId, scope),
    );

    // Every queued asset, not only the new ones: if an earlier run created them
    // and then died, this is what picks them up again.
    const queued = await step.run('list-queued-assets', async () => {
      const rows = await prisma.mediaAsset.findMany({
        where: { campaignId: payload.campaignId, brandId: scope.brandId, status: 'QUEUED' },
        select: { id: true },
      });
      return rows.map((row) => row.id);
    });

    if (queued.length > 0) {
      await step.sendEvent(
        'request-assets',
        queued.map((assetId) => ({
          name: PIPELINE_EVENTS.assetGenerateRequested,
          data: { ...scope, assetId, campaignId: payload.campaignId, mode: 'generate' as const },
        })),
      );
    }

    return { ...fanOut, requested: queued.length };
  },
);
