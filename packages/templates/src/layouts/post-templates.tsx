import { artworkLabels } from '../labels';
import { defineTemplate } from '../registry';
import { fitTextSlot } from '../text-fit';
import { TemplateCanvas, resolveFontStack } from './shared';

const POST_SLOTS = {
  kicker: { maxChars: 40, maxLines: 1, minFontPx: 22, maxFontPx: 28, boxWidthPx: 900 },
  headline: { maxChars: 110, maxLines: 4, minFontPx: 44, maxFontPx: 72, boxWidthPx: 920 },
  body: { maxChars: 240, maxLines: 5, minFontPx: 28, maxFontPx: 38, boxWidthPx: 920 },
};

export const PostQuoteTemplate = defineTemplate({
  id: 'post.quote.v1',
  name: 'Editorial Quote',
  kind: 'POST',
  aspectRatios: ['4:5', '1:1', '16:9'],
  layouts: ['quote'],
  slots: POST_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, aspectRatio, language, data }) => {
    const tokens = brand.schemes[scheme];
    const quote = data.quote ?? data.headline ?? '';
    const fit = fitTextSlot(quote, POST_SLOTS.headline);
    return (
      <TemplateCanvas brand={brand} scheme={scheme} aspectRatio={aspectRatio} language={language}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 36,
          }}
        >
          <div
            style={{ fontSize: 112, lineHeight: 0.7, color: tokens.accentText, fontWeight: 800 }}
          >
            “
          </div>
          <blockquote
            style={{
              margin: 0,
              fontFamily: resolveFontStack(brand, language, 'heading'),
              fontSize: fit.fittedFontPx,
              lineHeight: 1.24,
              fontWeight: 700,
              color: tokens.text,
            }}
          >
            {quote}
          </blockquote>
          {data.attribution ? (
            <div style={{ fontSize: 30, fontWeight: 600, color: tokens.textMuted }}>
              — {data.attribution}
            </div>
          ) : null}
        </div>
      </TemplateCanvas>
    );
  },
});

export const PostStatTemplate = defineTemplate({
  id: 'post.stat.v1',
  name: 'Big Stat Spotlight',
  kind: 'POST',
  aspectRatios: ['4:5', '1:1', '16:9'],
  layouts: ['stat'],
  slots: POST_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, aspectRatio, language, data }) => {
    const tokens = brand.schemes[scheme];
    const label = data.statLabel ?? data.headline ?? '';
    const fit = fitTextSlot(label, POST_SLOTS.body);
    return (
      <TemplateCanvas brand={brand} scheme={scheme} aspectRatio={aspectRatio} language={language}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 28,
            backgroundColor: tokens.surface,
            borderRadius: brand.cornerRadiusPx,
            padding: 64,
            border: `2px solid ${tokens.border}`,
          }}
        >
          {data.kicker ? (
            <div
              style={{
                fontSize: 24,
                fontWeight: 700,
                color: tokens.accentText,
                textTransform: 'uppercase',
              }}
            >
              {data.kicker}
            </div>
          ) : null}
          <div
            style={{
              fontFamily: resolveFontStack(brand, language, 'heading'),
              fontSize: 156,
              lineHeight: 1,
              fontWeight: 800,
              color: tokens.primaryText,
            }}
          >
            {data.statValue ?? '0%'}
          </div>
          <div
            style={{
              fontSize: fit.fittedFontPx + 10,
              lineHeight: 1.3,
              fontWeight: 600,
              color: tokens.text,
            }}
          >
            {label}
          </div>
          {data.body ? (
            <p style={{ margin: 0, fontSize: 28, lineHeight: 1.45, color: tokens.textMuted }}>
              {data.body}
            </p>
          ) : null}
        </div>
      </TemplateCanvas>
    );
  },
});

/** A cross or a tick with its word. The mark carries the meaning when there is no word. */
function VerdictLabel({
  verdict,
  word,
  color,
}: {
  verdict: 'myth' | 'fact';
  word?: string;
  color: string;
}) {
  return (
    <div
      style={{
        display: 'flex',
        alignItems: 'center',
        gap: 16,
        fontSize: 34,
        fontWeight: 800,
        color,
      }}
    >
      <svg
        width="44"
        height="44"
        viewBox="0 0 24 24"
        fill="none"
        stroke={color}
        strokeWidth="3.5"
        strokeLinecap="round"
      >
        <path d={verdict === 'myth' ? 'M5 5l14 14M19 5L5 19' : 'M4 12.5l5.5 5.5L20 7'} />
      </svg>
      {word ? <span>{word}</span> : null}
    </div>
  );
}

export const PostTipTemplate = defineTemplate({
  id: 'post.tip.v1',
  name: 'Actionable Tip Card',
  kind: 'POST',
  aspectRatios: ['4:5', '1:1'],
  layouts: ['tip', 'myth_vs_fact'],
  slots: POST_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, aspectRatio, language, data }) => {
    const tokens = brand.schemes[scheme];
    const headline = data.headline ?? '';
    const body = data.body ?? '';
    const hFit = fitTextSlot(headline, POST_SLOTS.headline);
    const bFit = fitTextSlot(body, POST_SLOTS.body);
    const labels = artworkLabels(language);
    // The headline of these is false: unlabelled, it would read as our advice.
    const mythVsFact = data.layout === 'myth_vs_fact';
    const pill = data.kicker ?? (mythVsFact ? undefined : labels.tip);
    return (
      <TemplateCanvas brand={brand} scheme={scheme} aspectRatio={aspectRatio} language={language}>
        <div
          style={{
            flex: 1,
            display: 'flex',
            flexDirection: 'column',
            justifyContent: 'center',
            gap: 32,
          }}
        >
          {pill ? (
            <div>
              <span
                style={{
                  display: 'inline-block',
                  padding: '10px 22px',
                  borderRadius: 999,
                  backgroundColor: tokens.accent,
                  color: tokens.onAccent,
                  fontSize: 24,
                  fontWeight: 700,
                }}
              >
                {pill}
              </span>
            </div>
          ) : null}
          {mythVsFact ? (
            <VerdictLabel verdict="myth" word={labels.myth} color={tokens.text} />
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
          <div
            style={{
              backgroundColor: tokens.surface,
              borderRadius: brand.cornerRadiusPx,
              border: `2px solid ${tokens.border}`,
              padding: 40,
              fontSize: bFit.fittedFontPx,
              lineHeight: 1.45,
              color: tokens.text,
              display: 'flex',
              flexDirection: 'column',
              gap: 20,
            }}
          >
            {mythVsFact ? (
              <VerdictLabel verdict="fact" word={labels.fact} color={tokens.text} />
            ) : null}
            <div>{body}</div>
          </div>
        </div>
      </TemplateCanvas>
    );
  },
});

export const PostAnnouncementTemplate = defineTemplate({
  id: 'post.announcement.v1',
  name: 'Brand Announcement',
  kind: 'POST',
  aspectRatios: ['4:5', '1:1', '16:9'],
  layouts: ['announcement', 'event', 'product_spotlight'],
  slots: POST_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, aspectRatio, language, data }) => {
    const tokens = brand.schemes[scheme];
    const headline = data.headline ?? '';
    const hFit = fitTextSlot(headline, POST_SLOTS.headline);
    return (
      <TemplateCanvas brand={brand} scheme={scheme} aspectRatio={aspectRatio} language={language}>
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
            <div style={{ fontSize: 26, fontWeight: 700, color: tokens.accentText }}>
              {data.kicker}
            </div>
          ) : null}
          <h1
            style={{
              margin: 0,
              fontFamily: resolveFontStack(brand, language, 'heading'),
              fontSize: hFit.fittedFontPx,
              lineHeight: 1.14,
              fontWeight: 800,
              color: tokens.text,
            }}
          >
            {headline}
          </h1>
          {data.body ? (
            <p style={{ margin: 0, fontSize: 32, lineHeight: 1.45, color: tokens.textMuted }}>
              {data.body}
            </p>
          ) : null}
          {data.ctaText ? (
            <div style={{ marginTop: 12 }}>
              <span
                style={{
                  display: 'inline-block',
                  padding: '18px 34px',
                  borderRadius: brand.cornerRadiusPx,
                  backgroundColor: tokens.primary,
                  color: tokens.onPrimary,
                  fontSize: 28,
                  fontWeight: 700,
                }}
              >
                {data.ctaText}
              </span>
            </div>
          ) : null}
        </div>
      </TemplateCanvas>
    );
  },
});

export const PostPhotoHeadlineTemplate = defineTemplate({
  id: 'post.photo-headline.v1',
  name: 'Photo + Headline Split',
  kind: 'POST',
  aspectRatios: ['4:5', '1:1'],
  layouts: ['photo_headline', 'testimonial'],
  slots: POST_SLOTS,
  schemes: ['light', 'dark', 'brand'],
  rtl: true,
  component: ({ brand, scheme, aspectRatio, language, data }) => {
    const tokens = brand.schemes[scheme];
    const headline = data.headline ?? data.quote ?? '';
    const hFit = fitTextSlot(headline, POST_SLOTS.headline);
    return (
      <TemplateCanvas brand={brand} scheme={scheme} aspectRatio={aspectRatio} language={language}>
        <div style={{ flex: 1, minHeight: 0, display: 'flex', flexDirection: 'column', gap: 32 }}>
          {/* The words take the room they need, the picture gets the rest. */}
          <div
            style={{
              flex: '1 1 0',
              minHeight: 0,
              borderRadius: brand.cornerRadiusPx,
              overflow: 'hidden',
              backgroundColor: tokens.surface,
              border: `2px solid ${tokens.border}`,
              display: 'flex',
              alignItems: 'center',
              justifyContent: 'center',
            }}
          >
            {data.imageUrl ? (
              <img
                src={data.imageUrl}
                alt={headline}
                style={{ width: '100%', height: '100%', objectFit: 'cover' }}
              />
            ) : null}
          </div>
          <div style={{ flex: '0 0 auto', display: 'flex', flexDirection: 'column', gap: 16 }}>
            {data.kicker ? (
              <div style={{ fontSize: 24, fontWeight: 700, color: tokens.accentText }}>
                {data.kicker}
              </div>
            ) : null}
            <h1
              style={{
                margin: 0,
                fontFamily: resolveFontStack(brand, language, 'heading'),
                fontSize: hFit.fittedFontPx - 4,
                lineHeight: 1.18,
                fontWeight: 800,
                color: tokens.text,
              }}
            >
              {headline}
            </h1>
            {data.body ? (
              <p style={{ margin: 0, fontSize: 28, lineHeight: 1.4, color: tokens.textMuted }}>
                {data.body}
              </p>
            ) : null}
          </div>
        </div>
      </TemplateCanvas>
    );
  },
});
