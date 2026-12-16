import {
  CampaignRequestedDataSchema,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  assertWithinBudget,
  fanOutCampaignAssets,
  prisma,
} from '@scribe/core';
import { inngest } from '../inngest/client';

export const CAMPAIGN_BRIEF_CONFIG = {
  id: 'campaign-brief',
  retries: 1 as const,
  concurrency: [{ key: 'event.data.brandId', limit: 1 }] as [{ key: string; limit: number }],
};

export const campaignBriefFn = inngest.createFunction(
  CAMPAIGN_BRIEF_CONFIG,
  { event: PIPELINE_EVENTS.campaignRequested },
  async ({ event, step }) => {
    const payload = CampaignRequestedDataSchema.parse(event.data);
    const fanOut = await step.run('fan-out-campaign', async () => {
      await assertWithinBudget(prisma, {
        organizationId: payload.organizationId,
        brandId: payload.brandId,
        campaignId: payload.campaignId,
      });
      return fanOutCampaignAssets(
        prisma,
        SYSTEM_ACTOR,
        payload.campaignId,
        { organizationId: payload.organizationId, brandId: payload.brandId },
      );
    });

    if (fanOut.createdAssetIds.length > 0) {
      await step.sendEvent(
        'fan-out-asset-events',
        fanOut.createdAssetIds.map((assetId) => ({
          name: PIPELINE_EVENTS.assetGenerateRequested,
          data: {
            organizationId: payload.organizationId,
            brandId: payload.brandId,
            assetId,
            campaignId: payload.campaignId,
            actorId: SYSTEM_ACTOR.id,
          },
        })),
      );
    }

    return fanOut;
  },
);
