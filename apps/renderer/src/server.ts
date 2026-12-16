import { createServer } from 'node:http';
import { pathToFileURL } from 'node:url';
import { serve } from 'inngest/node';
import {
  PIPELINE_EVENTS,
  AssetRenderRequestedDataSchema,
  FakeRenderer,
  type Renderer,
  logger,
} from '@scribe/core';
import { PlaywrightChromiumRenderer } from './chromium-renderer';
import { rendererInngest } from './inngest';

export const RENDER_ASSET_CONFIG = {
  id: 'render-asset',
  retries: 2 as const,
  concurrency: [
    { key: 'event.data.organizationId', limit: 1 },
    { limit: 1 },
  ] as [{ key: string; limit: number }, { limit: number }],
};

export function selectRenderer(): Renderer {
  if (process.env.SCRIBE_FAKE_RENDERER === '1') {
    return new FakeRenderer();
  }
  return new PlaywrightChromiumRenderer(process.env.CHROMIUM_EXECUTABLE_PATH);
}

export async function executeRenderAssetJob(
  rawData: unknown,
  renderer: Renderer = selectRenderer(),
): Promise<{
  organizationId: string;
  brandId: string;
  assetId: string;
  version: number;
  outputCount: number;
  renderSeconds: number;
}> {
  const payload = AssetRenderRequestedDataSchema.parse(rawData);
  const startedAt = Date.now();
  const frames = payload.frames ?? [];
  const files = frames.length > 0
    ? await renderer.renderStills({
        assetId: payload.assetId,
        version: payload.version,
        frames,
        producePdf: payload.producePdf,
        pdfTitle: payload.pdfTitle,
      })
    : [];

  const renderSeconds = Number(((Date.now() - startedAt) / 1000).toFixed(3));
  return {
    organizationId: payload.organizationId,
    brandId: payload.brandId,
    assetId: payload.assetId,
    version: payload.version,
    outputCount: files.length,
    renderSeconds,
  };
}

export const renderAssetFn = rendererInngest.createFunction(
  RENDER_ASSET_CONFIG,
  { event: PIPELINE_EVENTS.assetRenderRequested },
  async ({ event, step }) => {
    const summary = await step.run('render-stills', async () => executeRenderAssetJob(event.data));
    await step.sendEvent('emit-asset-rendered', {
      name: PIPELINE_EVENTS.assetRendered,
      data: summary,
    });
    return summary;
  },
);

export const rendererFunctions = [renderAssetFn];

const isEntrypoint =
  typeof process.argv[1] === 'string' &&
  import.meta.url === pathToFileURL(process.argv[1]).href;

if (isEntrypoint) {
  const port = Number(process.env.RENDERER_PORT ?? 3200);
  const handler = serve({ client: rendererInngest, functions: rendererFunctions });
  createServer(handler).listen(port, () => {
    logger.info({ port }, 'Scribe media renderer listening (Inngest functions served)');
  });
}
