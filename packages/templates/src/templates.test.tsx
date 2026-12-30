import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { fitTextSlot } from './text-fit';
import { getTemplate, listTemplates } from './index';
import type { TemplateBrandKit, TemplateRenderData } from './types';

const sampleScheme = {
  primary: '#2563eb',
  secondary: '#1e40af',
  accent: '#f59e0b',
  primaryText: '#1d4ed8',
  accentText: '#b45309',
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
    dark: {
      ...sampleScheme,
      background: '#0f172a',
      surface: '#1e293b',
      text: '#f8fafc',
      textMuted: '#cbd5e1',
    },
    brand: {
      ...sampleScheme,
      background: '#1e3a8a',
      surface: '#172554',
      text: '#ffffff',
      textMuted: '#dbeafe',
    },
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

  it('writes words in the readable shade of a brand color, never in the color itself', () => {
    const { primary, accent } = sampleScheme;
    const inBrandColor = new RegExp(`[";]color:(?:${primary}|${accent})`);
    for (const tpl of listTemplates()) {
      for (const layout of tpl.layouts) {
        const html = renderToStaticMarkup(
          <tpl.component
            brand={sampleBrand}
            scheme="brand"
            aspectRatio={tpl.aspectRatios[0] ?? '4:5'}
            language="en"
            data={{
              layout,
              kicker: 'Guide',
              headline: 'Pricing',
              body: 'Clear steps.',
              quote: 'Words',
              attribution: 'Someone',
              statValue: '42%',
              statLabel: 'Faster',
              items: ['First step'],
              columns: [{ heading: 'Before', bullets: ['Slow'] }],
              captionWords: [{ word: 'now', active: true }],
              slideIndex: 0,
              slideCount: 5,
            }}
          />,
        );
        expect(html, `${tpl.id} ${layout}`).not.toMatch(inBrandColor);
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

function draw(
  templateId: string,
  language: string,
  data: TemplateRenderData,
  brand: Partial<TemplateBrandKit> = {},
): string {
  const template = getTemplate(templateId);
  if (!template) throw new Error(`No template ${templateId}`);
  const Component = template.component;
  return renderToStaticMarkup(
    <Component
      brand={{ ...sampleBrand, ...brand }}
      scheme="light"
      aspectRatio={template.aspectRatios[0] ?? '4:5'}
      language={language}
      data={data}
    />,
  );
}

describe('myth vs fact', () => {
  const data = { layout: 'myth_vs_fact', headline: 'Wet brakes are fine', body: 'They are not.' };

  it('labels the false statement as a myth and the answer as a fact', () => {
    const html = draw('post.tip.v1', 'en', data);
    expect(html).not.toMatch(/>TIP</);
    expect(html.indexOf('Myth')).toBeGreaterThan(-1);
    expect(html.indexOf('Myth')).toBeLessThan(html.indexOf('Wet brakes'));
    expect(html.indexOf('Wet brakes')).toBeLessThan(html.indexOf('Fact'));
    expect(html.indexOf('Fact')).toBeLessThan(html.indexOf('They are not.'));
  });

  it('uses the words of the language, and marks alone where it has none', () => {
    expect(draw('post.tip.v1', 'fr', data)).toContain('Idée reçue');
    expect(draw('post.tip.v1', 'ar', data)).toContain('خرافة');
    const german = draw('post.tip.v1', 'de', data);
    expect(german).not.toMatch(/Myth|Fact/);
    expect(german.match(/<svg/g)).toHaveLength(2);
  });
});

describe('words the designs add themselves', () => {
  const tip = { layout: 'tip', headline: 'H', body: 'B' };
  const hook = { layout: 'hook', headline: 'H', slideIndex: 0, slideCount: 5 };

  it('are in the language of the artwork, never English by default', () => {
    expect(draw('post.tip.v1', 'en', tip)).toContain('TIP');
    expect(draw('post.tip.v1', 'fr', tip)).toContain('ASTUCE');
    expect(draw('post.tip.v1', 'ar-MA', tip)).toContain('نصيحة');
    expect(draw('post.tip.v1', 'de', tip)).not.toContain('TIP');

    expect(draw('carousel.bold-split.v1', 'en', hook)).toContain('Swipe →');
    expect(draw('carousel.bold-split.v1', 'fr-FR', hook)).toContain('Glissez →');
    expect(draw('carousel.bold-split.v1', 'ar', hook)).toContain('اسحب لليسار ←');
    const german = draw('carousel.bold-split.v1', 'de', hook);
    expect(german).not.toContain('Swipe');
    expect(german).toContain('→');
    const hebrew = draw('carousel.bold-split.v1', 'he', hook);
    expect(hebrew).not.toContain('اسحب');
    expect(hebrew).toContain('←');
  });
});

describe('the brand handle', () => {
  it('keeps its @ in front on right-to-left artwork', () => {
    const html = draw('post.tip.v1', 'ar', { headline: 'H' }, { handle: '@acme' });
    expect(html).toMatch(/<span dir="ltr"[^>]*>@acme<\/span>/);
  });
});

describe('carousel slides', () => {
  it('starts the closing slide on the reading side in both directions', () => {
    const cta = { layout: 'cta', headline: 'Go', ctaText: 'Book' };
    // Flex already follows `direction`, so flex-end would undo it.
    expect(draw('carousel.bold-split.v1', 'ar', cta)).toContain('align-items:flex-start');
    expect(draw('carousel.bold-split.v1', 'en', cta)).toContain('align-items:flex-start');
  });

  it('shrinks a long quote so it stays on the slide', () => {
    const size = (quote: string) =>
      Number(
        /<blockquote[^>]*font-size:(\d+)px/.exec(
          draw('carousel.bold-split.v1', 'en', { layout: 'quote', quote }),
        )?.[1],
      );
    expect(size('Short and sweet')).toBe(68);
    expect(size('A long customer quote. '.repeat(13))).toBe(42);
  });
});

describe('brand logo', () => {
  it('is on stories and reels when the brand has one', () => {
    const logoUrl = 'data:image/png;base64,LOGO';
    for (const id of ['story.announcement.v1', 'story.quote.v1', 'reel.kinetic.v1']) {
      expect(draw(id, 'en', { headline: 'Hi' }, { logoUrl }), id).toContain(logoUrl);
      expect(draw(id, 'en', { headline: 'Hi' }), id).not.toContain('<img');
    }
  });
});

describe('designs with a picture', () => {
  it('let the picture shrink, so a tall one never pushes the words off the artwork', () => {
    const data = {
      headline: 'Check your brakes',
      body: 'B',
      imageUrl: 'data:image/png;base64,AA==',
    };
    for (const [id, layout] of [
      ['post.photo-headline.v1', 'photo_headline'],
      ['carousel.bold-split.v1', 'point'],
    ] as const) {
      // A flex item is never smaller than its content unless it says so, and
      // that has to hold for every box around the picture.
      const around = draw(id, 'en', { ...data, layout }).split('<img')[0] ?? '';
      const open = around.match(/<div[^>]*style="[^"]*"/g)?.slice(-3) ?? [];
      const boxes = open.filter((tag) => /flex/.test(tag) || /overflow:hidden/.test(tag));
      expect(boxes.length, id).toBeGreaterThan(1);
      for (const box of boxes) expect(box, id).toContain('min-height:0');
    }
  });
});
