import {
  AssetApprovedDataSchema,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  buildAssetExportBundle,
  createMediaStorageFromEnv,
  prisma,
  verifyAssetExportGrant,
} from '@scribe/core';
import { inngest } from '../inngest/client';

export const ASSET_EXPORT_CONFIG = {
  id: 'asset-export',
  retries: 1 as const,
  concurrency: [{ key: 'event.data.assetId', limit: 1 }] as [{ key: string; limit: number }],
};

/**
 * Reacts to `asset.approved` by re-verifying the database AssetReview FK +
 * currentVersion before prebuilding the clean downloadable bundle. Never sends
 * anything to any external social network.
 */
export const assetExportFn = inngest.createFunction(
  ASSET_EXPORT_CONFIG,
  { event: PIPELINE_EVENTS.assetApproved },
  async ({ event, step }) => {
    const payload = AssetApprovedDataSchema.parse(event.data);
    return step.run('prebuild-clean-export-bundle', async () => {
      const grant = await verifyAssetExportGrant(prisma, payload.assetId, {
        organizationId: payload.organizationId,
        brandId: payload.brandId,
      });
      if (!grant || grant.reviewId !== payload.reviewId || grant.version !== payload.version) {
        return { skipped: true, reason: 'unverified_approval_grant' };
      }

      const storage = createMediaStorageFromEnv();
      const bundle = await buildAssetExportBundle(
        prisma,
        storage,
        SYSTEM_ACTOR,
        payload.assetId,
        {
          scope: {
            organizationId: payload.organizationId,
            brandId: payload.brandId,
          },
        },
      );

      return {
        assetId: payload.assetId,
        filename: bundle.filename,
        isClean: bundle.isClean,
        entryCount: bundle.entryPaths.length,
      };
    });
  },
);
