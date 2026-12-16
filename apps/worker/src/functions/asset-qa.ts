import {
  AssetRenderedDataSchema,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  evaluateAssetQa,
  getAsset,
  getOrDefaultBrandKitSnapshot,
  prisma,
  transitionAsset,
  type Prisma,
} from '@scribe/core';
import { inngest } from '../inngest/client';

export const ASSET_QA_CONFIG = {
  id: 'asset-qa',
  retries: 1 as const,
};

export const assetQaFn = inngest.createFunction(
  ASSET_QA_CONFIG,
  { event: PIPELINE_EVENTS.assetRendered },
  async ({ event, step }) => {
    const payload = AssetRenderedDataSchema.parse(event.data);
    return step.run('evaluate-rendered-asset-qa', async () => {
      const asset = await getAsset(prisma, SYSTEM_ACTOR, payload.assetId, {
        organizationId: payload.organizationId,
        brandId: payload.brandId,
      });
      if (!asset) {
        return { skipped: true, reason: 'asset_not_found' };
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

      if (asset.status === 'RENDERING' || asset.status === 'QUEUED') {
        await transitionAsset(
          prisma,
          { id: asset.id, brandId: asset.brandId, status: asset.status },
          'PENDING_REVIEW',
          SYSTEM_ACTOR,
          {
            action: 'asset.render.complete',
            organizationId: payload.organizationId,
            qaReport: qa as unknown as Prisma.InputJsonValue,
          },
        );
      }

      return { assetId: asset.id, overallQa: qa.overall };
    });
  },
);
