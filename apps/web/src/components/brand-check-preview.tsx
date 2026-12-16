'use client';

import { useState } from 'react';
import {
  getCanvasDimensions,
  listTemplates,
  type ColorSchemeName,
  type TemplateBrandKit,
  type TemplateKind,
} from '@scribe/templates';

interface Props {
  brand: TemplateBrandKit;
  languages: string[];
}

const PREVIEW_KINDS: Array<{ kind: TemplateKind; label: string }> = [
  { kind: 'POST', label: 'Single post' },
  { kind: 'CAROUSEL', label: 'Carousel cover' },
  { kind: 'STORY', label: 'Story' },
  { kind: 'SLIDES', label: 'Slide deck' },
  { kind: 'REEL', label: 'Reel frame' },
];

export function BrandCheckPreview({ brand, languages }: Props) {
  const [scheme, setScheme] = useState<ColorSchemeName>('light');
  const [language, setLanguage] = useState<string>(languages[0] ?? 'en');
  const [showSafeZones, setShowSafeZones] = useState(false);

  const isArabic = language.toLowerCase().startsWith('ar');
  const availableLanguages = Array.from(new Set([...languages, 'en', 'ar']));

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div
          className="inline-flex overflow-hidden rounded-[4px] border border-border-field"
          role="group"
          aria-label="Color scheme"
        >
          {(['light', 'dark', 'brand'] as const).map((name) => {
            const active = scheme === name;
            return (
              <button
                key={name}
                type="button"
                aria-pressed={active}
                onClick={() => setScheme(name)}
                className={`min-h-11 cursor-pointer border-r border-border-field px-3.5 text-xs capitalize last:border-r-0 ${
                  active
                    ? 'bg-panel-3 font-semibold text-fg'
                    : 'bg-transparent text-muted hover:text-fg'
                }`}
              >
                {name}
              </button>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <label className="flex min-h-11 cursor-pointer items-center gap-2 text-xs text-muted">
            <input
              type="checkbox"
              checked={showSafeZones}
              onChange={(e) => setShowSafeZones(e.target.checked)}
              className="size-4 rounded-[3px] border-border-field accent-[#7CC8F0]"
            />
            <span>Safe zones</span>
          </label>
          <div
            className="inline-flex overflow-hidden rounded-[4px] border border-border-field"
            role="group"
            aria-label="Preview language"
          >
            {availableLanguages.map((lang) => {
              const active = language === lang;
              return (
                <button
                  key={lang}
                  type="button"
                  aria-pressed={active}
                  onClick={() => setLanguage(lang)}
                  className={`min-h-11 cursor-pointer border-r border-border-field px-3 font-mono text-xs uppercase last:border-r-0 ${
                    active
                      ? 'bg-panel-3 font-semibold text-fg'
                      : 'bg-transparent text-muted hover:text-fg'
                  }`}
                >
                  {lang}
                </button>
              );
            })}
          </div>
        </div>
      </div>

      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-5">
        {PREVIEW_KINDS.map(({ kind, label }) => {
          const tpl = listTemplates({ kind, language })[0] ?? listTemplates({ kind })[0];
          if (!tpl) return null;
          const ratio = tpl.aspectRatios[0] ?? '4:5';
          const dims = getCanvasDimensions(ratio);
          const scale = 230 / dims.width;
          const scaledHeight = Math.round(dims.height * scale);
          const Component = tpl.component;

          return (
            <div
              key={kind}
              className="flex flex-col gap-2 rounded-[4px] border border-border bg-bg p-3"
            >
              <div className="flex items-center justify-between text-xs">
                <span className="font-semibold text-fg">{label}</span>
                <span className="font-mono text-[11px] text-muted">{ratio}</span>
              </div>
              <div
                className="relative mx-auto overflow-hidden rounded-[3px] border border-border bg-panel-2"
                style={{ width: 230, height: scaledHeight }}
              >
                <div
                  style={{
                    width: dims.width,
                    height: dims.height,
                    transform: `scale(${scale})`,
                    transformOrigin: 'top left',
                  }}
                >
                  <Component
                    brand={brand}
                    scheme={scheme}
                    aspectRatio={ratio}
                    language={language}
                    data={{
                      layout: tpl.layouts[0],
                      kicker: isArabic ? 'رؤية العلامة' : 'Brand Preview',
                      headline: isArabic
                        ? `هوية ${brand.brandName} جاهزة للنشر`
                        : `${brand.brandName}: Consistent across every channel`,
                      body: isArabic
                        ? 'محتوى مصمم بدقة حسب الألوان والخطوط الرسمية دون الحاجة لأدوات خارجية.'
                        : 'Structured layouts, AA contrast tokens, and platform-safe captions rendered deterministically.',
                      quote: isArabic
                        ? 'الألوان والوضوح هما أساس الثقة الرقمية.'
                        : 'Design systems turn one insight into five ready-to-post formats.',
                      attribution: brand.brandName,
                      statValue: '98%',
                      statLabel: isArabic ? 'توافق بصري كامل' : 'On-brand consistency',
                      items: isArabic
                        ? ['خطوة واضحة', 'ألوان متباينة', 'جاهز للتنزيل']
                        : ['Clear framing', 'Verified AA contrast', 'Ready to export'],
                      ctaText: isArabic ? 'اكتشف المزيد' : 'Read the guide',
                      captionWords: isArabic
                        ? [
                            { word: 'تصميم', active: false },
                            { word: 'متناسق', active: true },
                            { word: 'لكل', active: false },
                            { word: 'منصة', active: false },
                          ]
                        : [
                            { word: 'On-brand', active: false },
                            { word: 'storytelling', active: true },
                            { word: 'made', active: false },
                            { word: 'repeatable', active: false },
                          ],
                      showSafeZones,
                      slideIndex: 0,
                      slideCount: 5,
                      progressPct: 38,
                    }}
                  />
                </div>
              </div>
            </div>
          );
        })}
      </div>
    </div>
  );
}
