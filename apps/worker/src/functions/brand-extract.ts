import {
  BrandExtractRequestedDataSchema,
  PIPELINE_EVENTS,
  systemActorFor,
  getBrand,
  getOpenRouterApiKey,
  prisma,
  runBrandExtraction,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { eventTenant, tenantScope } from './tenant';

export const BRAND_EXTRACT_CONFIG = {
  id: 'brand-extract',
  retries: 1 as const,
  concurrency: [{ key: 'event.data.brandId', limit: 1 }] as [{ key: string; limit: number }],
};

export const brandExtractFn = inngest.createFunction(
  BRAND_EXTRACT_CONFIG,
  { event: PIPELINE_EVENTS.brandExtractRequested },
  async ({ event, step }) => {
    const payload = BrandExtractRequestedDataSchema.parse(event.data);
    return step.run('extract-brand-suggestion', async () => {
      // The organisation is the brand's, read from the database; a payload
      // naming another one stops the run.
      const tenant = await eventTenant(
        prisma,
        { kind: 'brand', id: payload.brandId },
        { organizationId: payload.organizationId },
      );
      if (!tenant) {
        return { skipped: true, reason: 'brand_not_found' };
      }
      const actor = systemActorFor(tenant.organizationId);
      const brand = await getBrand(prisma, actor, tenant.brandId);
      if (!brand) {
        return { skipped: true, reason: 'brand_not_found' };
      }
      const openRouterApiKey = (await getOpenRouterApiKey(prisma, actor)) ?? undefined;
      const suggestion = await runBrandExtraction(prisma, actor, brand.id, {
        baseUrl: payload.url ?? brand.primaryUrl,
        openRouterApiKey,
        scope: tenantScope(tenant),
      });
      return { suggestionId: suggestion.id, status: suggestion.status };
    });
  },
);
