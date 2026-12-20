import {
  CampaignBriefSchema,
  settleCampaignStatus,
  AssetRenderedDataSchema,
  PIPELINE_EVENTS,
  systemActorFor,
  evaluateAssetQa,
  getAsset,
  getOrDefaultBrandKitSnapshot,
  prisma,
  transitionAsset,
  type Prisma,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { eventTenant, tenantScope } from './tenant';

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
      // The organisation is the asset's, read from the database; a payload
      // naming another one stops the run.
      const tenant = await eventTenant(
        prisma,
        { kind: 'asset', id: payload.assetId },
        { organizationId: payload.organizationId, brandId: payload.brandId },
      );
      if (!tenant) {
        return { skipped: true, reason: 'asset_not_found' };
      }
      const actor = systemActorFor(tenant.organizationId);
      const scope = tenantScope(tenant);
      const asset = await getAsset(prisma, actor, payload.assetId, scope);
      if (!asset) {
        return { skipped: true, reason: 'asset_not_found' };
      }

      const kit = await getOrDefaultBrandKitSnapshot(prisma, actor, asset.brandId, scope);

      // The asset was edited or restarted while this version was rendering: a
      // newer job is on its way and will report for itself.
      if (asset.status !== 'RENDERING' || asset.currentVersion !== payload.version) {
        return { skipped: true, reason: 'asset_moved_on' };
      }

      const campaign = asset.campaignId
        ? await prisma.campaign.findUnique({
            where: { id: asset.campaignId },
            select: { brief: true },
          })
        : null;
      const brief = campaign?.brief ? CampaignBriefSchema.parse(campaign.brief) : null;

      const qa = evaluateAssetQa({
        kind: asset.kind,
        spec: asset.spec,
        copy: asset.copy,
        formatProfiles: asset.formatProfiles,
        brandKit: kit,
        briefFacts: brief?.facts,
        doNotSay: brief?.doNotSay,
        renderedFiles: payload.files,
      });

      await transitionAsset(
        prisma,
        { id: asset.id, brandId: asset.brandId, status: asset.status },
        'PENDING_REVIEW',
        actor,
        {
          action: 'asset.render.complete',
          organizationId: scope.organizationId,
          qaReport: qa as unknown as Prisma.InputJsonValue,
          metadata: { version: payload.version, outputs: payload.outputCount },
        },
      );
      if (asset.campaignId) {
        await settleCampaignStatus(prisma, actor, asset.campaignId, scope);
      }

      return { assetId: asset.id, overallQa: qa.overall };
    });
  },
);
