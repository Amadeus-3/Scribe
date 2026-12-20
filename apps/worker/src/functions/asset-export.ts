import {
  AssetApprovedDataSchema,
  PIPELINE_EVENTS,
  systemActorFor,
  buildAssetExportBundle,
  createMediaStorageFromEnv,
  prisma,
  verifyAssetExportGrant,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { eventTenant, tenantScope } from './tenant';

export const ASSET_EXPORT_CONFIG = {
  id: 'asset-export',
  retries: 1 as const,
  concurrency: [{ key: 'event.data.assetId', limit: 1 }] as [{ key: string; limit: number }],
};

/**
 * Reacts to `asset.approved` by re-verifying the database AssetReview FK +
 * currentVersion before prebuilding the clean downloadable bundle. Never sends
 * anything to any external social network. The organisation is the asset's,
 * read from the database; a payload naming another one stops the run.
 */
export const assetExportFn = inngest.createFunction(
  ASSET_EXPORT_CONFIG,
  { event: PIPELINE_EVENTS.assetApproved },
  async ({ event, step }) => {
    const payload = AssetApprovedDataSchema.parse(event.data);
    return step.run('prebuild-clean-export-bundle', async () => {
      const tenant = await eventTenant(
        prisma,
        { kind: 'asset', id: payload.assetId },
        { organizationId: payload.organizationId, brandId: payload.brandId },
      );
      if (!tenant) {
        return { skipped: true, reason: 'asset_not_found' };
      }
      const scope = tenantScope(tenant);
      const grant = await verifyAssetExportGrant(prisma, payload.assetId, scope);
      if (!grant || grant.reviewId !== payload.reviewId || grant.version !== payload.version) {
        return { skipped: true, reason: 'unverified_approval_grant' };
      }

      const storage = createMediaStorageFromEnv();
      const bundle = await buildAssetExportBundle(
        prisma,
        storage,
        systemActorFor(tenant.organizationId),
        payload.assetId,
        { scope },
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
