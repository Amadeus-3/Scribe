import { describe, expect, it } from 'vitest';
import {
  BrandInputSchema,
  parseLanguageList,
  slugifyBrandName,
} from './brand';

describe('brand domain schemas & helpers', () => {
  it('slugifies brand names cleanly with fallback', () => {
    expect(slugifyBrandName('  Wisely & Rich! ')).toBe('wisely-rich');
    expect(slugifyBrandName('***')).toBe('brand');
  });

  it('parses and deduplicates language codes with en fallback', () => {
    expect(parseLanguageList('en, AR, en, fr')).toEqual(['en', 'ar', 'fr']);
    expect(parseLanguageList('   ')).toEqual(['en']);
  });

  it('validates BrandInputSchema and rejects non-HTTP URLs', () => {
    const parsed = BrandInputSchema.parse({
      name: 'Acme Studio',
      primaryUrl: 'https://acme.example.com',
      languages: ['en', 'ar'],
    });
    expect(parsed.timezone).toBe('UTC');
    expect(parsed.languages).toEqual(['en', 'ar']);

    expect(() =>
      BrandInputSchema.parse({
        name: 'Bad',
        primaryUrl: 'ftp://acme.example.com',
      }),
    ).toThrow();
  });
});
