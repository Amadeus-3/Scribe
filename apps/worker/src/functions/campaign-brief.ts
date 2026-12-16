import { NonRetriableError } from 'inngest';
import {
  BudgetExceededError,
  CampaignRequestedDataSchema,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  ensureCampaignBrief,
  fanOutCampaignAssets,
  getOpenRouterApiKey,
  markCampaignFailed,
  prisma,
} from '@scribe/core';
import { inngest } from '../inngest/client';

export const CAMPAIGN_BRIEF_CONFIG = {
  id: 'campaign-brief',
  retries: 1 as const,
  concurrency: [{ key: 'event.data.brandId', limit: 1 }] as [{ key: string; limit: number }],
};

/**
 * Start a campaign: write its brief if nobody has, create the planned assets,
 * and ask for each one to be written. Safe to run twice: the brief is only
 * written when missing and only missing assets are created.
 */
export const campaignBriefFn = inngest.createFunction(
  {
    ...CAMPAIGN_BRIEF_CONFIG,
    onFailure: async ({ event, error }) => {
      const inner = CampaignRequestedDataSchema.safeParse(event.data.event?.data);
      if (!inner.success) return;
      await markCampaignFailed(prisma, SYSTEM_ACTOR, inner.data.campaignId, error.message, {
        organizationId: inner.data.organizationId,
        brandId: inner.data.brandId,
      });
    },
  },
  { event: PIPELINE_EVENTS.campaignRequested },
  async ({ event, step }) => {
    const payload = CampaignRequestedDataSchema.parse(event.data);
    const scope = { organizationId: payload.organizationId, brandId: payload.brandId };

    await step.run('write-brief', async () => {
      const openRouterApiKey = await getOpenRouterApiKey(prisma, SYSTEM_ACTOR);
      if (!openRouterApiKey) {
        throw new NonRetriableError('Save an OpenRouter API key in Settings first.');
      }
      try {
        return await ensureCampaignBrief(
          prisma,
          SYSTEM_ACTOR,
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
      fanOutCampaignAssets(prisma, SYSTEM_ACTOR, payload.campaignId, scope),
    );

    // Every queued asset, not only the new ones: if an earlier run created them
    // and then died, this is what picks them up again.
    const queued = await step.run('list-queued-assets', async () => {
      const rows = await prisma.mediaAsset.findMany({
        where: { campaignId: payload.campaignId, brandId: payload.brandId, status: 'QUEUED' },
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
