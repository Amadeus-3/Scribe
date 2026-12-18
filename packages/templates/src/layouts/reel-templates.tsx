import { defineTemplate } from '../registry';
import { fitTextSlot } from '../text-fit';
import { TemplateCanvas, resolveFontStack } from './shared';

const REEL_SLOTS = {
  onScreenText: { maxChars: 90, maxLines: 4, minFontPx: 44, maxFontPx: 72, boxWidthPx: 820 },
};

export const ReelKineticTemplate = defineTemplate({
  id: 'reel.kinetic.v1',
  name: 'Kinetic Brand Reel',
  kind: 'REEL',
  aspectRatios: ['9:16'],
  layouts: ['headline', 'image', 'stat', 'list', 'quote', 'split', 'end_card'],
  slots: REEL_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, language, data }) => {
    const tokens = brand.schemes[scheme];
    const headline = data.headline ?? '';
    const fit = fitTextSlot(headline, REEL_SLOTS.onScreenText);

    return (
      <TemplateCanvas
        brand={brand}
        scheme={scheme}
        aspectRatio="9:16"
        language={language}
        padding={72}
        showFooter={false}
        showSafeZones={data.showSafeZones}
        safeZoneTop={220}
        safeZoneBottom={480}
        safeZoneRight={160}
      >
        {data.progressPct !== undefined ? (
          <div
            style={{
              position: 'absolute',
              top: 14,
              left: 0,
              width: `${Math.max(0, Math.min(100, data.progressPct))}%`,
              height: 8,
              backgroundColor: tokens.primary,
            }}
          />
        ) : null}

        <div
          style={{
            flex: 1,
            paddingTop: 200,
            paddingBottom: 460,
            paddingInlineEnd: 100,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 28,
          }}
        >
          {data.imageUrl ? (
            <div
              style={{
                height: 460,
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
              fontSize: fit.fittedFontPx,
              lineHeight: 1.18,
              fontWeight: 800,
              color: tokens.text,
            }}
          >
            {headline}
          </h1>

          {data.captionWords && data.captionWords.length > 0 ? (
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                gap: 10,
                backgroundColor: tokens.surface,
                border: `2px solid ${tokens.border}`,
                borderRadius: brand.cornerRadiusPx,
                padding: '18px 24px',
                fontSize: 38,
                fontWeight: 800,
              }}
            >
              {data.captionWords.map((item, idx) => (
                <span
                  key={`${idx}-${item.word}`}
                  style={{
                    color: item.active ? tokens.accent : tokens.text,
                    textDecoration: item.active ? 'underline' : 'none',
                  }}
                >
                  {item.word}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      </TemplateCanvas>
    );
  },
});
