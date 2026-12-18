import {
  BrandExtractRequestedDataSchema,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  getBrand,
  getOpenRouterApiKey,
  prisma,
  runBrandExtraction,
} from '@scribe/core';
import { inngest } from '../inngest/client';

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
      const brand = await getBrand(prisma, SYSTEM_ACTOR, payload.brandId);
      if (!brand) {
        return { skipped: true, reason: 'brand_not_found' };
      }
      const openRouterApiKey =
        (await getOpenRouterApiKey(prisma, SYSTEM_ACTOR)) ?? undefined;
      const suggestion = await runBrandExtraction(
        prisma,
        SYSTEM_ACTOR,
        brand.id,
        {
          baseUrl: payload.url ?? brand.primaryUrl,
          openRouterApiKey,
          scope: { organizationId: payload.organizationId, brandId: brand.id },
        },
      );
      return { suggestionId: suggestion.id, status: suggestion.status };
    });
  },
);
