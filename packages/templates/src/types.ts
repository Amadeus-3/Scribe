import type { ReactElement } from 'react';

export type TemplateKind = 'POST' | 'CAROUSEL' | 'STORY' | 'SLIDES' | 'REEL';
export type ColorSchemeName = 'light' | 'dark' | 'brand';
export type AspectRatio = '4:5' | '1:1' | '9:16' | '16:9';

export interface ColorSchemeTokens {
  primary: string;
  secondary: string;
  accent: string;
  /** The two brand colors in a shade that stays readable as words. */
  primaryText: string;
  accentText: string;
  background: string;
  surface: string;
  text: string;
  textMuted: string;
  onPrimary: string;
  onAccent: string;
  border: string;
  positive: string;
  negative: string;
}

export interface TemplateBrandKit {
  brandName: string;
  handle?: string;
  logoUrl?: string | null;
  schemes: Record<ColorSchemeName, ColorSchemeTokens>;
  headingFont: string;
  bodyFont: string;
  cornerRadiusPx: number;
  logoPlacement?: 'top-left' | 'top-right' | 'bottom-left' | 'bottom-right';
  watermarkEnabled?: boolean;
}

export interface TemplateSlotSpec {
  maxChars: number;
  maxLines: number;
  minFontPx: number;
  maxFontPx: number;
  boxWidthPx: number;
}

export interface TemplateRenderData {
  // Common / Post / Story / Carousel slide / Deck slide / Reel frame
  layout?: string;
  headline?: string;
  kicker?: string;
  body?: string;
  quote?: string;
  attribution?: string;
  statValue?: string;
  statLabel?: string;
  items?: string[];
  columns?: Array<{ heading: string; bullets: string[] }>;
  tableRows?: string[][];
  chartBars?: Array<{ label: string; value: number }>;
  ctaText?: string;
  imageUrl?: string | null;
  slideIndex?: number;
  slideCount?: number;
  // Reel caption / frame extras
  captionWords?: Array<{ word: string; active: boolean }>;
  showSafeZones?: boolean;
  progressPct?: number;
  /** A clip plays behind this frame, so its background stays see-through. */
  clipBackdrop?: boolean;
}

export interface TemplateRenderProps {
  brand: TemplateBrandKit;
  scheme: ColorSchemeName;
  aspectRatio: AspectRatio;
  language: string;
  data: TemplateRenderData;
  assets?: Record<string, string>;
}

export interface TemplateDefinition {
  id: string;
  name: string;
  kind: TemplateKind;
  aspectRatios: readonly AspectRatio[];
  layouts: readonly string[];
  slots: Record<string, TemplateSlotSpec>;
  schemes: readonly ColorSchemeName[];
  rtl: boolean;
  component: (props: TemplateRenderProps) => ReactElement;
}

const RTL_LANG_PREFIXES = ['ar', 'he', 'fa', 'ur', 'ps', 'sd', 'yi'];

export function isRtlLanguage(language: string): boolean {
  const base = language.trim().toLowerCase().split(/[-_]/)[0] ?? 'en';
  return RTL_LANG_PREFIXES.includes(base);
}

export function getCanvasDimensions(aspectRatio: AspectRatio): { width: number; height: number } {
  switch (aspectRatio) {
    case '4:5':
      return { width: 1080, height: 1350 };
    case '1:1':
      return { width: 1080, height: 1080 };
    case '9:16':
      return { width: 1080, height: 1920 };
    case '16:9':
      return { width: 1920, height: 1080 };
  }
}
