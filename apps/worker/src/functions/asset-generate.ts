import {
  AssetGenerateRequestedDataSchema,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  assertWithinBudget,
  evaluateAssetQa,
  getAsset,
  getOrDefaultBrandKitSnapshot,
  prisma,
  transitionAsset,
  type Prisma,
} from '@scribe/core';
import { inngest } from '../inngest/client';

export const ASSET_GENERATE_CONFIG = {
  id: 'asset-generate',
  retries: 2 as const,
  concurrency: [{ key: 'event.data.brandId', limit: 2 }] as [{ key: string; limit: number }],
};

export const assetGenerateFn = inngest.createFunction(
  ASSET_GENERATE_CONFIG,
  { event: PIPELINE_EVENTS.assetGenerateRequested },
  async ({ event, step }) => {
    const payload = AssetGenerateRequestedDataSchema.parse(event.data);
    const prepared = await step.run('prepare-asset-render', async () => {
      await assertWithinBudget(prisma, {
        organizationId: payload.organizationId,
        brandId: payload.brandId,
        campaignId: payload.campaignId ?? undefined,
        assetId: payload.assetId,
      });

      const asset = await getAsset(prisma, SYSTEM_ACTOR, payload.assetId, {
        organizationId: payload.organizationId,
        brandId: payload.brandId,
      });
      if (!asset) {
        throw new Error(`Asset ${payload.assetId} not found`);
      }

      if (asset.status === 'QUEUED') {
        await transitionAsset(
          prisma,
          { id: asset.id, brandId: asset.brandId, status: asset.status },
          'RENDERING',
          SYSTEM_ACTOR,
          {
            action: 'asset.render.start',
            organizationId: payload.organizationId,
          },
        );
      }

      const kit = await getOrDefaultBrandKitSnapshot(prisma, SYSTEM_ACTOR, asset.brandId, {
        organizationId: payload.organizationId,
        brandId: asset.brandId,
      });
      const qa = evaluateAssetQa({
        kind: asset.kind,
        spec: asset.spec,
        copy: asset.copy,
        formatProfiles: asset.formatProfiles,
        brandKit: kit,
      });
      await prisma.mediaAsset.update({
        where: { id: asset.id },
        data: { qaReport: qa as unknown as Prisma.InputJsonValue },
      });

      return {
        organizationId: payload.organizationId,
        brandId: payload.brandId,
        assetId: asset.id,
        version: asset.currentVersion,
        producePdf: asset.kind === 'CAROUSEL' || asset.kind === 'SLIDES',
        pdfTitle: asset.title,
      };
    });

    await step.sendEvent('request-render', {
      name: PIPELINE_EVENTS.assetRenderRequested,
      data: prepared,
    });

    return prepared;
  },
);
