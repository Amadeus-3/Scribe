import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { serve } from 'inngest/node';
import {
  AssetRenderRequestedDataSchema,
  FakeRenderer,
  PIPELINE_EVENTS,
  SYSTEM_ACTOR,
  createMediaStorageFromEnv,
  logger,
  markAssetFailed,
  prisma,
  type Renderer,
} from '@scribe/core';
import { PlaywrightChromiumRenderer } from './chromium-renderer';
import { rendererInngest } from './inngest';
import { renderAsset } from './render-asset';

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
      await markAssetFailed(prisma, SYSTEM_ACTOR, inner.data.assetId, error.message, {
        organizationId: inner.data.organizationId,
        brandId: inner.data.brandId,
      });
    },
  },
  { event: PIPELINE_EVENTS.assetRenderRequested },
  async ({ event, step }) => {
    // One step: rendered files are far too large to pass between steps.
    const summary = await step.run('render-and-store', () =>
      renderAsset(event.data, {
        db: prisma,
        storage: createMediaStorageFromEnv(),
        renderer: selectRenderer(),
      }),
    );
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
  const port = Number(process.env.RENDERER_PORT ?? 4200);
  const handler = serve({ client: rendererInngest, functions: rendererFunctions });
  createServer(handler).listen(port, () => {
    logger.info({ port }, 'Scribe media renderer listening (Inngest functions served)');
  });
}
