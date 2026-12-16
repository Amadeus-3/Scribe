import { describe, expect, it } from 'vitest';
import { FakeRenderer, PIPELINE_EVENTS } from '@scribe/core';
import { executeRenderAssetJob, RENDER_ASSET_CONFIG, renderAssetFn } from './server';

describe('apps/renderer', () => {
  it('enforces serialized per-org and global concurrency limits', () => {
    expect(RENDER_ASSET_CONFIG.concurrency).toEqual([
      { key: 'event.data.organizationId', limit: 1 },
      { limit: 1 },
    ]);
    expect(renderAssetFn.id('')).toContain('render-asset');
    expect(PIPELINE_EVENTS.assetRenderRequested).toBe('scribe/asset.render.requested');
  });

  it('executes a still render job via FakeRenderer without launching Chromium', async () => {
    const renderer = new FakeRenderer();
    const summary = await executeRenderAssetJob(
      {
        organizationId: 'org_default',
        brandId: 'brd_1',
        assetId: 'ast_1',
        version: 1,
        producePdf: true,
        frames: [
          { index: 0, renderHash: 'h0', html: '<div>Slide 0</div>', width: 1080, height: 1350 },
        ],
      },
      renderer,
    );
    expect(summary.outputCount).toBe(2); // cover/slide PNG + PDF
    expect(renderer.renderedHashes).toEqual(['h0']);
  });
});
