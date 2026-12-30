import { defineTemplate } from '../registry';
import { fitTextSlot } from '../text-fit';
import type { TemplateRenderProps } from '../types';
import { TemplateCanvas, resolveFontStack } from './shared';

const SLIDES_SLOTS = {
  headline: { maxChars: 90, maxLines: 2, minFontPx: 42, maxFontPx: 68, boxWidthPx: 1680 },
  body: { maxChars: 360, maxLines: 7, minFontPx: 26, maxFontPx: 34, boxWidthPx: 1680 },
};

function SlideDeckBody({ brand, scheme, language, data }: TemplateRenderProps) {
  const tokens = brand.schemes[scheme];
  const layout = data.layout ?? 'bullets';
  const headline = data.headline ?? '';
  const hFit = fitTextSlot(headline, SLIDES_SLOTS.headline);

  if (layout === 'title' || layout === 'section' || layout === 'closing') {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          gap: 28,
        }}
      >
        {data.kicker ? (
          <div style={{ fontSize: 28, fontWeight: 700, color: tokens.accentText }}>
            {data.kicker}
          </div>
        ) : null}
        <h1
          style={{
            margin: 0,
            fontFamily: resolveFontStack(brand, language, 'heading'),
            fontSize: 84,
            lineHeight: 1.12,
            fontWeight: 800,
          }}
        >
          {headline}
        </h1>
        {data.body ? (
          <p
            style={{
              margin: 0,
              fontSize: 34,
              lineHeight: 1.45,
              color: tokens.textMuted,
              maxWidth: 1320,
            }}
          >
            {data.body}
          </p>
        ) : null}
      </div>
    );
  }

  if (layout === 'big_number') {
    return (
      <div style={{ flex: 1, display: 'flex', alignItems: 'center', gap: 64 }}>
        <div
          style={{
            fontFamily: resolveFontStack(brand, language, 'heading'),
            fontSize: 180,
            fontWeight: 800,
            color: tokens.primaryText,
            lineHeight: 1,
          }}
        >
          {data.statValue ?? '0'}
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 18 }}>
          <h2 style={{ margin: 0, fontSize: 52, fontWeight: 800 }}>{data.statLabel ?? headline}</h2>
          {data.body ? (
            <p style={{ margin: 0, fontSize: 30, color: tokens.textMuted }}>{data.body}</p>
          ) : null}
        </div>
      </div>
    );
  }

  if (layout === 'two_columns' && data.columns && data.columns.length > 0) {
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 32 }}>
        <h2
          style={{
            margin: 0,
            fontFamily: resolveFontStack(brand, language, 'heading'),
            fontSize: hFit.fittedFontPx,
          }}
        >
          {headline}
        </h2>
        <div style={{ flex: 1, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 36 }}>
          {data.columns.slice(0, 2).map((col, idx) => (
            <div
              key={`${idx}-${col.heading}`}
              style={{
                backgroundColor: tokens.surface,
                border: `2px solid ${tokens.border}`,
                borderRadius: brand.cornerRadiusPx,
                padding: 36,
              }}
            >
              <h3 style={{ margin: '0 0 18px', fontSize: 34, color: tokens.primaryText }}>
                {col.heading}
              </h3>
              <ul
                style={{
                  margin: 0,
                  paddingInlineStart: 28,
                  display: 'grid',
                  gap: 12,
                  fontSize: 28,
                }}
              >
                {col.bullets.map((b, bi) => (
                  <li key={`${bi}-${b.slice(0, 10)}`}>{b}</li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </div>
    );
  }

  if (layout === 'chart' && data.chartBars && data.chartBars.length > 0) {
    const maxVal = Math.max(1, ...data.chartBars.map((b) => b.value));
    return (
      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 28 }}>
        <h2
          style={{
            margin: 0,
            fontFamily: resolveFontStack(brand, language, 'heading'),
            fontSize: hFit.fittedFontPx,
          }}
        >
          {headline}
        </h2>
        <div
          style={{
            flex: 1,
            display: 'flex',
            alignItems: 'flex-end',
            gap: 36,
            backgroundColor: tokens.surface,
            borderRadius: brand.cornerRadiusPx,
            border: `2px solid ${tokens.border}`,
            padding: 48,
          }}
        >
          {data.chartBars.slice(0, 6).map((bar, idx) => {
            const pct = Math.max(8, Math.round((bar.value / maxVal) * 100));
            return (
              <div
                key={`${idx}-${bar.label}`}
                style={{
                  flex: 1,
                  height: '100%',
                  display: 'flex',
                  flexDirection: 'column',
                  justifyContent: 'flex-end',
                  alignItems: 'center',
                  gap: 14,
                }}
              >
                <div style={{ fontSize: 26, fontWeight: 700 }}>{bar.value}</div>
                <div
                  style={{
                    width: '65%',
                    height: `${pct}%`,
                    backgroundColor: idx % 2 === 0 ? tokens.primary : tokens.accent,
                    borderRadius: 8,
                  }}
                />
                <div style={{ fontSize: 24, color: tokens.textMuted, textAlign: 'center' }}>
                  {bar.label}
                </div>
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 28,
      }}
    >
      <h2
        style={{
          margin: 0,
          fontFamily: resolveFontStack(brand, language, 'heading'),
          fontSize: hFit.fittedFontPx,
        }}
      >
        {headline}
      </h2>
      {data.items && data.items.length > 0 ? (
        <ul
          style={{
            margin: 0,
            paddingInlineStart: 36,
            display: 'grid',
            gap: 18,
            fontSize: 32,
            lineHeight: 1.4,
          }}
        >
          {data.items.map((item, idx) => (
            <li key={`${idx}-${item.slice(0, 12)}`}>{item}</li>
          ))}
        </ul>
      ) : data.quote ? (
        <blockquote style={{ margin: 0, fontSize: 44, lineHeight: 1.4, color: tokens.text }}>
          “{data.quote}”
          {data.attribution ? (
            <div style={{ marginTop: 20, fontSize: 28, color: tokens.textMuted }}>
              — {data.attribution}
            </div>
          ) : null}
        </blockquote>
      ) : data.body ? (
        <p style={{ margin: 0, fontSize: 32, lineHeight: 1.5, color: tokens.textMuted }}>
          {data.body}
        </p>
      ) : null}
    </div>
  );
}

export const SlidesExecutiveTemplate = defineTemplate({
  id: 'slides.executive.v1',
  name: 'Executive 16:9 Deck',
  kind: 'SLIDES',
  aspectRatios: ['16:9'],
  layouts: [
    'title',
    'agenda',
    'section',
    'bullets',
    'two_columns',
    'big_number',
    'quote',
    'chart',
    'closing',
  ],
  slots: SLIDES_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: (props) => (
    <TemplateCanvas
      brand={props.brand}
      scheme={props.scheme}
      aspectRatio="16:9"
      language={props.language}
      padding={72}
      slideIndex={props.data.slideIndex}
      slideCount={props.data.slideCount}
    >
      <SlideDeckBody {...props} />
    </TemplateCanvas>
  ),
});

export const SlidesCleanGridTemplate = defineTemplate({
  id: 'slides.clean-grid.v1',
  name: 'Clean Grid 16:9 Deck',
  kind: 'SLIDES',
  aspectRatios: ['16:9'],
  layouts: [
    'title',
    'agenda',
    'section',
    'bullets',
    'two_columns',
    'big_number',
    'quote',
    'chart',
    'closing',
  ],
  slots: SLIDES_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: (props) => (
    <TemplateCanvas
      brand={props.brand}
      scheme={props.scheme}
      aspectRatio="16:9"
      language={props.language}
      padding={84}
      slideIndex={props.data.slideIndex}
      slideCount={props.data.slideCount}
    >
      <SlideDeckBody {...props} />
    </TemplateCanvas>
  ),
});
