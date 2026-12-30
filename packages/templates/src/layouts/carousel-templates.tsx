import { defineTemplate } from '../registry';
import { swipeHint } from '../labels';
import { fitTextSlot } from '../text-fit';
import type { TemplateRenderProps } from '../types';
import { TemplateCanvas, resolveFontStack } from './shared';

const CAROUSEL_SLOTS = {
  headline: { maxChars: 90, maxLines: 3, minFontPx: 46, maxFontPx: 72, boxWidthPx: 900 },
  body: { maxChars: 240, maxLines: 6, minFontPx: 28, maxFontPx: 38, boxWidthPx: 900 },
};

function CarouselSlideBody({
  brand,
  scheme,
  language,
  data,
  variant,
}: TemplateRenderProps & { variant: 'bold' | 'minimal' | 'card' }) {
  const tokens = brand.schemes[scheme];
  const layout = data.layout ?? 'point';
  const headline = data.headline ?? '';
  const quote = data.quote ?? headline;
  const hFit = fitTextSlot(layout === 'quote' ? quote : headline, CAROUSEL_SLOTS.headline);
  const bFit = fitTextSlot(data.body ?? '', CAROUSEL_SLOTS.body);
  const isFirst = (data.slideIndex ?? 0) === 0;

  if (layout === 'stat') {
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
        <div
          style={{
            fontFamily: resolveFontStack(brand, language, 'heading'),
            fontSize: 152,
            lineHeight: 1,
            fontWeight: 800,
            color: tokens.accentText,
          }}
        >
          {data.statValue ?? '0'}
        </div>
        <div style={{ fontSize: 44, fontWeight: 700, lineHeight: 1.25, color: tokens.text }}>
          {data.statLabel ?? headline}
        </div>
      </div>
    );
  }

  if (layout === 'quote') {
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
        <div style={{ fontSize: 96, lineHeight: 0.7, color: tokens.accentText, fontWeight: 800 }}>
          “
        </div>
        <blockquote
          style={{
            margin: 0,
            fontFamily: resolveFontStack(brand, language, 'heading'),
            fontSize: hFit.fittedFontPx - 4,
            lineHeight: 1.28,
            fontWeight: 700,
          }}
        >
          {quote}
        </blockquote>
        {data.attribution ? (
          <div style={{ fontSize: 28, color: tokens.textMuted }}>— {data.attribution}</div>
        ) : null}
      </div>
    );
  }

  if (layout === 'list' && data.items && data.items.length > 0) {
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
            fontSize: hFit.fittedFontPx - 6,
            lineHeight: 1.2,
            fontWeight: 800,
          }}
        >
          {headline}
        </h2>
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gap: 18 }}>
          {data.items.slice(0, 5).map((item, idx) => (
            <li
              key={`${idx}-${item.slice(0, 12)}`}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 20,
                backgroundColor: tokens.surface,
                border: `2px solid ${tokens.border}`,
                borderRadius: brand.cornerRadiusPx,
                padding: '22px 26px',
                fontSize: 30,
                lineHeight: 1.35,
              }}
            >
              <span
                style={{
                  width: 42,
                  height: 42,
                  borderRadius: 999,
                  backgroundColor: tokens.primary,
                  color: tokens.onPrimary,
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontWeight: 800,
                  fontSize: 22,
                  flexShrink: 0,
                }}
              >
                {idx + 1}
              </span>
              <span>{item}</span>
            </li>
          ))}
        </ul>
      </div>
    );
  }

  if (layout === 'cta') {
    return (
      <div
        style={{
          flex: 1,
          display: 'flex',
          flexDirection: 'column',
          justifyContent: 'center',
          // Follows the reading direction by itself.
          alignItems: 'flex-start',
          gap: 32,
          backgroundColor: tokens.surface,
          border: `2px solid ${tokens.border}`,
          borderRadius: brand.cornerRadiusPx,
          padding: 64,
        }}
      >
        <h2
          style={{
            margin: 0,
            fontFamily: resolveFontStack(brand, language, 'heading'),
            fontSize: hFit.fittedFontPx,
            lineHeight: 1.18,
            fontWeight: 800,
          }}
        >
          {headline}
        </h2>
        {data.ctaText ? (
          <span
            style={{
              display: 'inline-block',
              padding: '20px 38px',
              borderRadius: brand.cornerRadiusPx,
              backgroundColor: tokens.primary,
              color: tokens.onPrimary,
              fontSize: 32,
              fontWeight: 700,
            }}
          >
            {data.ctaText}
          </span>
        ) : null}
      </div>
    );
  }

  return (
    <div
      style={{
        flex: 1,
        minHeight: 0,
        display: 'flex',
        flexDirection: 'column',
        justifyContent: 'center',
        gap: 28,
        ...(variant === 'card'
          ? {
              backgroundColor: tokens.surface,
              border: `2px solid ${tokens.border}`,
              borderRadius: brand.cornerRadiusPx,
              padding: 56,
            }
          : {}),
      }}
    >
      {data.kicker ? (
        <div style={{ fontSize: 24, fontWeight: 700, color: tokens.accentText }}>{data.kicker}</div>
      ) : null}
      {variant === 'bold' && data.imageUrl ? (
        <div
          style={{
            // Smaller when the words need the room.
            flex: '0 1 360px',
            minHeight: 0,
            borderRadius: brand.cornerRadiusPx,
            overflow: 'hidden',
            border: `2px solid ${tokens.border}`,
          }}
        >
          <img
            src={data.imageUrl}
            alt={headline}
            style={{ width: '100%', height: '100%', objectFit: 'cover' }}
          />
        </div>
      ) : null}
      <h1
        style={{
          margin: 0,
          fontFamily: resolveFontStack(brand, language, 'heading'),
          fontSize: hFit.fittedFontPx,
          lineHeight: 1.16,
          fontWeight: 800,
          color: tokens.text,
        }}
      >
        {headline}
      </h1>
      {data.body ? (
        <p
          style={{
            margin: 0,
            fontSize: bFit.fittedFontPx,
            lineHeight: 1.45,
            color: tokens.textMuted,
          }}
        >
          {data.body}
        </p>
      ) : null}
      {isFirst ? (
        <div style={{ marginTop: 12, fontSize: 24, fontWeight: 700, color: tokens.accentText }}>
          {swipeHint(language)}
        </div>
      ) : null}
    </div>
  );
}

export const CarouselBoldSplitTemplate = defineTemplate({
  id: 'carousel.bold-split.v1',
  name: 'Bold Split Carousel',
  kind: 'CAROUSEL',
  aspectRatios: ['4:5', '1:1'],
  layouts: ['hook', 'point', 'stat', 'quote', 'list', 'cta'],
  slots: CAROUSEL_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: (props) => (
    <TemplateCanvas
      brand={props.brand}
      scheme={props.scheme}
      aspectRatio={props.aspectRatio}
      language={props.language}
      slideIndex={props.data.slideIndex}
      slideCount={props.data.slideCount}
    >
      <CarouselSlideBody {...props} variant="bold" />
    </TemplateCanvas>
  ),
});

export const CarouselMinimalEditorialTemplate = defineTemplate({
  id: 'carousel.minimal-editorial.v1',
  name: 'Minimal Editorial Carousel',
  kind: 'CAROUSEL',
  aspectRatios: ['4:5', '1:1'],
  layouts: ['hook', 'point', 'stat', 'quote', 'list', 'cta'],
  slots: CAROUSEL_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: (props) => (
    <TemplateCanvas
      brand={props.brand}
      scheme={props.scheme}
      aspectRatio={props.aspectRatio}
      language={props.language}
      slideIndex={props.data.slideIndex}
      slideCount={props.data.slideCount}
      padding={88}
    >
      <CarouselSlideBody {...props} variant="minimal" />
    </TemplateCanvas>
  ),
});

export const CarouselCardGridTemplate = defineTemplate({
  id: 'carousel.card-grid.v1',
  name: 'Card Frame Carousel',
  kind: 'CAROUSEL',
  aspectRatios: ['4:5', '1:1'],
  layouts: ['hook', 'point', 'stat', 'quote', 'list', 'cta'],
  slots: CAROUSEL_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: (props) => (
    <TemplateCanvas
      brand={props.brand}
      scheme={props.scheme}
      aspectRatio={props.aspectRatio}
      language={props.language}
      slideIndex={props.data.slideIndex}
      slideCount={props.data.slideCount}
    >
      <CarouselSlideBody {...props} variant="card" />
    </TemplateCanvas>
  ),
});
