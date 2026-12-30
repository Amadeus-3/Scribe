import { pathToFileURL } from 'node:url';
import { NonRetriableError } from 'inngest';
import { serve } from 'inngest/node';
import {
  AssetRenderRequestedDataSchema,
  EventTenantMismatchError,
  FakeRenderer,
  PIPELINE_EVENTS,
  createInngestServer,
  createMediaStorageFromEnv,
  getEnv,
  logger,
  markAssetFailed,
  prisma,
  resolveEventTenant,
  systemActorFor,
  type Renderer,
} from '@scribe/core';
import { PlaywrightChromiumRenderer } from './chromium-renderer';
import { rendererInngest } from './inngest';
import { renderAsset } from './render-asset';

/**
 * Concurrency is keyed on the payload's organisation: that only shares out
 * render capacity fairly. What the render may touch is decided from the
 * asset's own organisation in the database (see `renderAsset`).
 */
export const RENDER_ASSET_CONFIG = {
  id: 'render-asset',
  retries: 2 as const,
  concurrency: [{ key: 'event.data.organizationId', limit: 1 }, { limit: 1 }] as [
    { key: string; limit: number },
    { limit: number },
  ],
};

export function selectRenderer(): Renderer {
  if (process.env.SCRIBE_FAKE_RENDERER === '1') {
    return new FakeRenderer();
  }
  return new PlaywrightChromiumRenderer(process.env.CHROMIUM_EXECUTABLE_PATH);
}

export const renderAssetFn = rendererInngest.createFunction(
  {
    ...RENDER_ASSET_CONFIG,
    onFailure: async ({ event, error }) => {
      const inner = AssetRenderRequestedDataSchema.safeParse(event.data.event?.data);
      if (!inner.success) return;
      // Mark only an asset that belongs where the payload says. Otherwise a
      // forged event could still mark another tenant's asset failed through
      // this path.
      const tenant = await resolveEventTenant(
        prisma,
        { kind: 'asset', id: inner.data.assetId },
        { organizationId: inner.data.organizationId, brandId: inner.data.brandId },
      ).catch((e: unknown) => {
        if (e instanceof EventTenantMismatchError) return null;
        throw e;
      });
      if (!tenant) return;
      await markAssetFailed(
        prisma,
        systemActorFor(tenant.organizationId),
        inner.data.assetId,
        error.message,
        { organizationId: tenant.organizationId, brandId: tenant.brandId },
      );
    },
  },
  { event: PIPELINE_EVENTS.assetRenderRequested },
  async ({ event, step }) => {
    // One step: rendered files are far too large to pass between steps.
    const summary = await step.run('render-and-store', async () => {
      try {
        return await renderAsset(event.data, {
          db: prisma,
          storage: createMediaStorageFromEnv(),
          renderer: selectRenderer(),
        });
      } catch (e) {
        // A payload naming another tenant than its asset is permanent, and
        // nothing legitimate sends one: stop loudly rather than retry.
        if (e instanceof EventTenantMismatchError) {
          logger.error(
            { assetId: event.data.assetId, organizationId: event.data.organizationId },
            'render request names a different tenant than its asset; refusing it',
          );
          throw new NonRetriableError(e.message, { cause: e });
        }
        throw e;
      }
    });
    if (!summary) return { skipped: true, reason: 'asset_moved_on' };
    await step.sendEvent('emit-asset-rendered', {
      name: PIPELINE_EVENTS.assetRendered,
      data: summary,
    });
    return summary;
  },
);

export const rendererFunctions = [renderAssetFn];

const isEntrypoint =
  typeof process.argv[1] === 'string' && import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  // A setting that is missing must stop the deploy, not every job after it.
  getEnv();
  const port = Number(process.env.RENDERER_PORT ?? 4200);
  const handler = serve({ client: rendererInngest, functions: rendererFunctions });
  createInngestServer(handler).listen(port, () => {
    logger.info({ port }, 'Plurafold media renderer listening (Inngest functions served)');
  });
}
