import { describe, expect, it } from 'vitest';
import { fontCssHref, previewFontFamilies } from './brand-fonts';

const font = (family: string, source: 'google' | 'uploaded' | 'system' = 'google') => ({
  family,
  source,
  weights: [400],
});

describe('fonts of a preview', () => {
  it('loads the brand’s fonts and the two the designs fall back to, each once', () => {
    expect(
      previewFontFamilies({ heading: font('Bricolage Grotesque'), body: font('Inter') }),
    ).toEqual(['Bricolage Grotesque', 'Inter', 'Cairo']);
  });

  it('does not ask Google for a font that is not theirs', () => {
    expect(
      previewFontFamilies({ heading: font('House', 'uploaded'), body: font('Arial', 'system') }),
    ).toEqual(['Inter', 'Cairo']);
  });

  it('keeps names with spaces and signs whole', () => {
    expect(fontCssHref(['IBM Plex Sans', 'a&b'])).toBe(
      '/api/fonts/css?family=IBM+Plex+Sans&family=a%26b',
    );
  });
});
