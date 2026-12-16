import { describe, expect, it } from 'vitest';
import { PIPELINE_EVENTS } from '@scribe/core';
import { RENDER_ASSET_CONFIG, renderAssetFn } from './server';

describe('apps/renderer wiring', () => {
  it('enforces serialized per-org and global concurrency limits', () => {
    expect(RENDER_ASSET_CONFIG.concurrency).toEqual([
      { key: 'event.data.organizationId', limit: 1 },
      { limit: 1 },
    ]);
    expect(renderAssetFn.id('')).toContain('render-asset');
    expect(PIPELINE_EVENTS.assetRenderRequested).toBe('scribe/asset.render.requested');
  });
});
