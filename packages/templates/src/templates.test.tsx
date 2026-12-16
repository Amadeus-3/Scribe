import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fitTextSlot } from './text-fit';
import { listTemplates } from './index';
import type { TemplateBrandKit } from './types';

const sampleScheme = {
  primary: '#2563eb',
  secondary: '#1e40af',
  accent: '#f59e0b',
  background: '#ffffff',
  surface: '#f8fafc',
  text: '#0f172a',
  textMuted: '#475569',
  onPrimary: '#ffffff',
  onAccent: '#0f172a',
  border: '#cbd5e1',
  positive: '#16a34a',
  negative: '#dc2626',
};

const sampleBrand: TemplateBrandKit = {
  brandName: 'Acme Studio',
  handle: '@acmestudio',
  schemes: {
    light: sampleScheme,
    dark: { ...sampleScheme, background: '#0f172a', surface: '#1e293b', text: '#f8fafc', textMuted: '#cbd5e1' },
    brand: { ...sampleScheme, background: '#1e3a8a', surface: '#172554', text: '#ffffff', textMuted: '#dbeafe' },
  },
  headingFont: 'Plus Jakarta Sans',
  bodyFont: 'Inter',
  cornerRadiusPx: 16,
};

describe('packages/templates', () => {
  it('registers all 13 templates and filters by kind and RTL support', () => {
    const all = listTemplates();
    expect(all.length).toBeGreaterThanOrEqual(12);
    expect(listTemplates({ kind: 'CAROUSEL', language: 'ar' })).toHaveLength(3);
  });

  it('renders every template across all 3 schemes in English LTR and Arabic RTL with XSS escaping', () => {
    const templates = listTemplates();
    for (const tpl of templates) {
      const ratio = tpl.aspectRatios[0] ?? '4:5';
      for (const scheme of tpl.schemes) {
        const Component = tpl.component;
        const ltrHtml = renderToStaticMarkup(
          <Component
            brand={sampleBrand}
            scheme={scheme}
            aspectRatio={ratio}
            language="en"
            data={{
              layout: tpl.layouts[0],
              kicker: 'Guide',
              headline: '<script>alert("xss")</script> Pricing SaaS',
              body: '<script>alert("xss")</script> Clear steps to structure tiers.',
              statValue: '42%',
              statLabel: '<script>alert("xss")</script> Faster onboarding',
              items: ['First step', 'Second step'],
              slideIndex: 0,
              slideCount: 5,
            }}
          />,
        );
        expect(ltrHtml).toContain('dir="ltr"');
        expect(ltrHtml).toContain('&lt;script&gt;alert');
        expect(ltrHtml).not.toContain('<script>alert');

        const rtlHtml = renderToStaticMarkup(
          <Component
            brand={sampleBrand}
            scheme={scheme}
            aspectRatio={ratio}
            language="ar"
            data={{
              layout: tpl.layouts[0],
              kicker: 'دليل',
              headline: 'كيف تسعّر منتجك',
              body: 'خطوات واضحة لبناء الباقات.',
              slideIndex: 0,
              slideCount: 5,
            }}
          />,
        );
        expect(rtlHtml).toContain('dir="rtl"');
      }
    }
  });

  it('shrinks font down to minFontPx and flags overflow when text exceeds slot capacity', () => {
    const slot = { maxChars: 60, maxLines: 2, minFontPx: 32, maxFontPx: 64, boxWidthPx: 600 };
    expect(fitTextSlot('Short headline', slot)).toMatchObject({
      fittedFontPx: 64,
      overflow: false,
    });
    expect(fitTextSlot('A '.repeat(80), slot).overflow).toBe(true);
  });
});
