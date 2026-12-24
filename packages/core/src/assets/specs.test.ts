import { describe, expect, it } from 'vitest';
import { CarouselSpecSchema, defaultAssetSpec, parseAssetSpec } from './specs';

describe('assets/specs', () => {
  it('provides valid default specs for all five AssetKinds', () => {
    for (const kind of ['POST', 'CAROUSEL', 'STORY', 'SLIDES', 'REEL'] as const) {
      const def = defaultAssetSpec(kind, 'Pricing Strategy');
      expect(() => parseAssetSpec(kind, def)).not.toThrow();
    }
  });

  it('accepts the longest title an asset may have', () => {
    for (const kind of ['POST', 'CAROUSEL', 'STORY', 'SLIDES', 'REEL'] as const) {
      expect(() => defaultAssetSpec(kind, 'x'.repeat(200))).not.toThrow();
    }
  });

  it('requires factId on carousel stat and quote slides (facts rule)', () => {
    expect(() =>
      CarouselSpecSchema.parse({
        slides: [
          { layout: 'hook', headline: 'Hook' },
          { layout: 'stat', value: '42%', label: 'Growth' }, // missing factId
          { layout: 'cta', headline: 'Go', action: 'Click' },
        ],
      }),
    ).toThrow();
  });
});
