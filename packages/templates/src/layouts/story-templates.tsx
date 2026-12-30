import { defineTemplate } from '../registry';
import { fitTextSlot } from '../text-fit';
import { BrandLogo, TemplateCanvas, resolveFontStack } from './shared';

const STORY_SLOTS = {
  headline: { maxChars: 90, maxLines: 4, minFontPx: 48, maxFontPx: 76, boxWidthPx: 920 },
  body: { maxChars: 200, maxLines: 5, minFontPx: 30, maxFontPx: 40, boxWidthPx: 920 },
};

export const StoryAnnouncementTemplate = defineTemplate({
  id: 'story.announcement.v1',
  name: 'Story Safe-Zone Card',
  kind: 'STORY',
  aspectRatios: ['9:16'],
  layouts: ['announcement', 'poll', 'countdown', 'link_sticker'],
  slots: STORY_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, aspectRatio, language, data }) => {
    const tokens = brand.schemes[scheme];
    const headline = data.headline ?? '';
    const hFit = fitTextSlot(headline, STORY_SLOTS.headline);
    return (
      <TemplateCanvas
        brand={brand}
        scheme={scheme}
        aspectRatio={aspectRatio}
        language={language}
        padding={80}
        showFooter={false}
        showSafeZones={data.showSafeZones}
        safeZoneTop={250}
        safeZoneBottom={250}
      >
        <div
          style={{
            flex: 1,
            paddingTop: 220,
            paddingBottom: 220,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 36,
          }}
        >
          <BrandLogo brand={brand} heightPx={72} />
          <div style={{ fontSize: 28, fontWeight: 700, color: tokens.accentText }}>
            {data.kicker ?? brand.brandName}
          </div>
          <h1
            style={{
              margin: 0,
              fontFamily: resolveFontStack(brand, language, 'heading'),
              fontSize: hFit.fittedFontPx,
              lineHeight: 1.15,
              fontWeight: 800,
              color: tokens.text,
            }}
          >
            {headline}
          </h1>
          {data.body ? (
            <p style={{ margin: 0, fontSize: 34, lineHeight: 1.45, color: tokens.textMuted }}>
              {data.body}
            </p>
          ) : null}
          {data.ctaText ? (
            <div
              style={{
                alignSelf: 'flex-start',
                padding: '20px 36px',
                borderRadius: brand.cornerRadiusPx,
                backgroundColor: tokens.primary,
                color: tokens.onPrimary,
                fontSize: 30,
                fontWeight: 700,
              }}
            >
              {data.ctaText}
            </div>
          ) : null}
        </div>
      </TemplateCanvas>
    );
  },
});

export const StoryQuoteTemplate = defineTemplate({
  id: 'story.quote.v1',
  name: 'Story Quote Highlight',
  kind: 'STORY',
  aspectRatios: ['9:16'],
  layouts: ['quote'],
  slots: STORY_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, aspectRatio, language, data }) => {
    const tokens = brand.schemes[scheme];
    const quote = data.quote ?? data.headline ?? '';
    const hFit = fitTextSlot(quote, STORY_SLOTS.headline);
    return (
      <TemplateCanvas
        brand={brand}
        scheme={scheme}
        aspectRatio={aspectRatio}
        language={language}
        padding={80}
        showSafeZones={data.showSafeZones}
        safeZoneTop={250}
        safeZoneBottom={250}
      >
        <div
          style={{
            flex: 1,
            paddingTop: 180,
            paddingBottom: 160,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 28,
          }}
        >
          <div
            style={{ fontSize: 100, lineHeight: 0.7, color: tokens.accentText, fontWeight: 800 }}
          >
            “
          </div>
          <blockquote
            style={{
              margin: 0,
              fontFamily: resolveFontStack(brand, language, 'heading'),
              fontSize: hFit.fittedFontPx - 4,
              lineHeight: 1.25,
              fontWeight: 700,
            }}
          >
            {quote}
          </blockquote>
          {data.attribution ? (
            <div style={{ fontSize: 30, color: tokens.textMuted }}>— {data.attribution}</div>
          ) : null}
        </div>
      </TemplateCanvas>
    );
  },
});
