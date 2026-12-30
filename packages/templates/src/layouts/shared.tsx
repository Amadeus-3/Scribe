import type { CSSProperties, ReactNode } from 'react';
import {
  getCanvasDimensions,
  isRtlLanguage,
  type AspectRatio,
  type ColorSchemeName,
  type ColorSchemeTokens,
  type TemplateBrandKit,
} from '../types';

export function resolveFontStack(
  brand: TemplateBrandKit,
  language: string,
  role: 'heading' | 'body',
): string {
  const primary = role === 'heading' ? brand.headingFont : brand.bodyFont;
  if (isRtlLanguage(language)) {
    return `"${primary}", "Cairo", "Noto Sans Arabic", Tahoma, sans-serif`;
  }
  return `"${primary}", "Inter", system-ui, -apple-system, sans-serif`;
}

/** The brand's logo, for designs without the footer that usually carries it. */
export function BrandLogo({
  brand,
  heightPx,
  style,
}: {
  brand: TemplateBrandKit;
  heightPx: number;
  style?: CSSProperties;
}) {
  if (!brand.logoUrl) return null;
  return (
    <img
      src={brand.logoUrl}
      alt={brand.brandName}
      style={{
        alignSelf: 'flex-start',
        height: heightPx,
        width: 'auto',
        maxWidth: heightPx * 6,
        objectFit: 'contain',
        ...style,
      }}
    />
  );
}

export function TemplateCanvas({
  brand,
  scheme,
  aspectRatio,
  language,
  padding = 72,
  showFooter = true,
  slideIndex,
  slideCount,
  showSafeZones = false,
  safeZoneTop = 0,
  safeZoneBottom = 0,
  safeZoneRight = 0,
  backdropUrl,
  seeThrough = false,
  children,
}: {
  brand: TemplateBrandKit;
  scheme: ColorSchemeName;
  aspectRatio: AspectRatio;
  language: string;
  padding?: number;
  showFooter?: boolean;
  slideIndex?: number;
  slideCount?: number;
  showSafeZones?: boolean;
  safeZoneTop?: number;
  safeZoneBottom?: number;
  safeZoneRight?: number;
  /** Picture that fills the canvas behind the content. */
  backdropUrl?: string | null;
  /** No background at all, for frames laid over a video. */
  seeThrough?: boolean;
  children: ReactNode;
}) {
  const tokens: ColorSchemeTokens = brand.schemes[scheme];
  const { width, height } = getCanvasDimensions(aspectRatio);
  const rtl = isRtlLanguage(language);

  const rootStyle: CSSProperties = {
    width,
    height,
    position: 'relative',
    overflow: 'hidden',
    isolation: 'isolate',
    backgroundColor: seeThrough ? 'transparent' : tokens.background,
    color: tokens.text,
    fontFamily: resolveFontStack(brand, language, 'body'),
    display: 'flex',
    flexDirection: 'column',
    justifyContent: 'space-between',
    padding,
    boxSizing: 'border-box',
    direction: rtl ? 'rtl' : 'ltr',
    textAlign: rtl ? 'right' : 'left',
  };

  return (
    <div dir={rtl ? 'rtl' : 'ltr'} data-scheme={scheme} data-aspect={aspectRatio} style={rootStyle}>
      {backdropUrl && !seeThrough ? (
        <img
          src={backdropUrl}
          alt=""
          style={{
            position: 'absolute',
            inset: 0,
            zIndex: -1,
            width: '100%',
            height: '100%',
            objectFit: 'cover',
          }}
        />
      ) : null}

      {/* Subtle geometric accent bar */}
      <div
        style={{
          position: 'absolute',
          top: 0,
          left: 0,
          right: 0,
          height: 10,
          backgroundColor: tokens.accent,
        }}
      />

      <div style={{ flex: 1, display: 'flex', flexDirection: 'column', minHeight: 0 }}>
        {children}
      </div>

      {showFooter ? (
        <footer
          style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            borderTop: `2px solid ${tokens.border}`,
            paddingTop: 24,
            marginTop: 28,
            fontSize: 26,
            color: tokens.textMuted,
          }}
        >
          <div style={{ display: 'flex', alignItems: 'center', gap: 16 }}>
            {brand.logoUrl ? (
              <img
                src={brand.logoUrl}
                alt={brand.brandName}
                style={{ height: 42, width: 'auto', objectFit: 'contain' }}
              />
            ) : (
              <span
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  width: 38,
                  height: 38,
                  borderRadius: Math.min(12, brand.cornerRadiusPx),
                  backgroundColor: tokens.primary,
                  color: tokens.onPrimary,
                  fontWeight: 700,
                  fontSize: 20,
                }}
              >
                {brand.brandName.slice(0, 1).toUpperCase()}
              </span>
            )}
            <span style={{ fontWeight: 700, color: tokens.text }}>{brand.brandName}</span>
            {brand.handle ? <span dir="ltr">{brand.handle}</span> : null}
          </div>
          {slideIndex !== undefined && slideCount !== undefined ? (
            <span style={{ fontWeight: 700, color: tokens.accentText }}>
              {slideIndex + 1} / {slideCount}
            </span>
          ) : null}
        </footer>
      ) : null}

      {showSafeZones ? (
        <>
          {safeZoneTop > 0 ? (
            <div
              style={{
                position: 'absolute',
                top: 0,
                left: 0,
                right: 0,
                height: safeZoneTop,
                backgroundColor: 'rgba(239, 68, 68, 0.18)',
                borderBottom: '2px dashed rgba(239, 68, 68, 0.8)',
                pointerEvents: 'none',
              }}
            />
          ) : null}
          {safeZoneBottom > 0 ? (
            <div
              style={{
                position: 'absolute',
                bottom: 0,
                left: 0,
                right: 0,
                height: safeZoneBottom,
                backgroundColor: 'rgba(239, 68, 68, 0.18)',
                borderTop: '2px dashed rgba(239, 68, 68, 0.8)',
                pointerEvents: 'none',
              }}
            />
          ) : null}
          {safeZoneRight > 0 ? (
            <div
              style={{
                position: 'absolute',
                top: safeZoneTop,
                bottom: safeZoneBottom,
                right: 0,
                width: safeZoneRight,
                backgroundColor: 'rgba(239, 68, 68, 0.14)',
                borderLeft: '2px dashed rgba(239, 68, 68, 0.8)',
                pointerEvents: 'none',
              }}
            />
          ) : null}
        </>
      ) : null}
    </div>
  );
}
