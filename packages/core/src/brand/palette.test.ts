import { describe, expect, it } from 'vitest';
import { DerivedPaletteSchema, contrastRatio, deriveBrandPalette, hexToOklch } from './palette';

function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state * 1664525 + 1013904223) >>> 0;
    return state / 0xffffffff;
  };
}

function randomHex(rand: () => number): string {
  const ch = () => Math.floor(rand() * 256).toString(16).padStart(2, '0');
  return `#${ch()}${ch()}${ch()}`;
}

describe('OKLCH palette engine (property tests)', () => {
  it('guarantees WCAG AA contrast across all 3 schemes for 100 random palettes', () => {
    const rand = seededRandom(20261213);

    for (let i = 0; i < 100; i += 1) {
      const count = 1 + (i % 5);
      const inputs = Array.from({ length: count }, () => randomHex(rand));
      const palette = deriveBrandPalette(inputs);

      for (const schemeName of ['light', 'dark', 'brand'] as const) {
        const s = palette.schemes[schemeName];
        expect(contrastRatio(s.text, s.background), `${schemeName} text/bg #${i}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.text, s.surface), `${schemeName} text/surface #${i}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.textMuted, s.surface), `${schemeName} muted/surface #${i}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.onPrimary, s.primary), `${schemeName} onPrimary/primary #${i}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.onAccent, s.accent), `${schemeName} onAccent/accent #${i}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.positive, s.surface), `${schemeName} positive/surface #${i}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.negative, s.surface), `${schemeName} negative/surface #${i}`).toBeGreaterThanOrEqual(4.5);
        expect(contrastRatio(s.primary, s.surface), `${schemeName} primary/surface #${i}`).toBeGreaterThanOrEqual(3.0);
        expect(contrastRatio(s.accent, s.surface), `${schemeName} accent/surface #${i}`).toBeGreaterThanOrEqual(3.0);
        for (const role of ['primaryText', 'accentText'] as const) {
          for (const backdrop of ['background', 'surface'] as const) {
            expect(contrastRatio(s[role], s[backdrop]), `${schemeName} ${role}/${backdrop} #${i}`).toBeGreaterThanOrEqual(4.5);
          }
        }
      }
    }
  });

  it('records adjustments when an input primary is low-contrast yellow', () => {
    const palette = deriveBrandPalette(['#fef08a', '#f97316']);
    expect(palette.adjustments.length).toBeGreaterThan(0);
    expect(palette.schemes.light.primary).not.toBe('#fef08a');
    expect(contrastRatio(palette.schemes.light.onPrimary, palette.schemes.light.primary)).toBeGreaterThanOrEqual(4.5);

    const inputHue = hexToOklch('#f97316').h;
    const accentHue = hexToOklch(palette.schemes.dark.accent).h;
    const hueDiff = Math.min(Math.abs(inputHue - accentHue), 360 - Math.abs(inputHue - accentHue));
    expect(hueDiff).toBeLessThan(20);
  });

  it('gives palettes saved before these shades existed readable words, and leaves their colors alone', () => {
    const { inputs, schemes, adjustments } = deriveBrandPalette(['#1fa85c', '#1e1b4b', '#3aafa6']);
    const { primaryText: _p, accentText: _a, ...saved } = schemes.brand;
    const { brand } = DerivedPaletteSchema.parse({
      inputs,
      adjustments,
      schemes: { ...schemes, brand: saved },
    }).schemes;

    expect(brand).toMatchObject(saved);
    expect(contrastRatio(brand.accent, brand.background)).toBeLessThan(3);
    expect(contrastRatio(brand.accentText, brand.background)).toBeGreaterThanOrEqual(4.5);
    const hue = Math.abs(hexToOklch(brand.accentText).h - hexToOklch(brand.accent).h);
    expect(hue).toBeLessThan(10);
  });
});
