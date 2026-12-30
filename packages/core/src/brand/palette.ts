import { z } from 'zod';

export const HexColorSchema = z
  .string()
  .trim()
  .regex(/^#(?:[0-9a-fA-F]{6}|[0-9a-fA-F]{3})$/, 'Must be a valid hex color (#RGB or #RRGGBB).')
  .transform((hex) => normalizeHex(hex));

/**
 * `primaryText` and `accentText` are for words, the plain colors for shapes: a
 * shape is visible at 3:1, small words need 4.5:1. They are worked out on every
 * read, so palettes saved before they existed have them too.
 */
export const ColorRolesSchema = z.object({
  primary: HexColorSchema,
  secondary: HexColorSchema,
  accent: HexColorSchema,
  background: HexColorSchema,
  surface: HexColorSchema,
  text: HexColorSchema,
  textMuted: HexColorSchema,
  onPrimary: HexColorSchema,
  onAccent: HexColorSchema,
  border: HexColorSchema,
  positive: HexColorSchema,
  negative: HexColorSchema,
}).transform(withTextShades);
export type ColorRoles = z.infer<typeof ColorRolesSchema>;

export const ContrastAdjustmentSchema = z.object({
  scheme: z.enum(['light', 'dark', 'brand']),
  role: z.string(),
  against: z.string(),
  originalHex: HexColorSchema,
  adjustedHex: HexColorSchema,
  ratio: z.number().nonnegative(),
  reason: z.string(),
});
export type ContrastAdjustment = z.infer<typeof ContrastAdjustmentSchema>;

export const DerivedPaletteSchema = z.object({
  inputs: z.array(HexColorSchema).min(1).max(6),
  schemes: z.object({
    light: ColorRolesSchema,
    dark: ColorRolesSchema,
    brand: ColorRolesSchema,
  }),
  adjustments: z.array(ContrastAdjustmentSchema),
});
export type DerivedPalette = z.infer<typeof DerivedPaletteSchema>;

export interface OklchColor {
  l: number; // 0..1
  c: number; // 0..0.4
  h: number; // 0..360
}

export function normalizeHex(hex: string): string {
  const clean = hex.trim().toLowerCase();
  if (/^#[0-9a-f]{3}$/.test(clean)) {
    const r = clean[1]!;
    const g = clean[2]!;
    const b = clean[3]!;
    return `#${r}${r}${g}${g}${b}${b}`;
  }
  if (/^#[0-9a-f]{6}$/.test(clean)) {
    return clean;
  }
  throw new Error(`Invalid hex color: ${hex}`);
}

export function hexToRgb(hex: string): [number, number, number] {
  const norm = normalizeHex(hex);
  const r = Number.parseInt(norm.slice(1, 3), 16);
  const g = Number.parseInt(norm.slice(3, 5), 16);
  const b = Number.parseInt(norm.slice(5, 7), 16);
  return [r, g, b];
}

export function rgbToHex(r: number, g: number, b: number): string {
  const clamp = (v: number) => Math.max(0, Math.min(255, Math.round(v)));
  const hex2 = (v: number) => clamp(v).toString(16).padStart(2, '0');
  return `#${hex2(r)}${hex2(g)}${hex2(b)}`;
}

function srgbToLinear(c255: number): number {
  const c = c255 / 255;
  return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
}

function linearToSrgb(lin: number): number {
  const clamped = Math.max(0, Math.min(1, lin));
  const v =
    clamped <= 0.0031308
      ? 12.92 * clamped
      : 1.055 * Math.pow(clamped, 1 / 2.4) - 0.055;
  return Math.round(v * 255);
}

export function relativeLuminance(hex: string): number {
  const [r, g, b] = hexToRgb(hex);
  return 0.2126 * srgbToLinear(r) + 0.7152 * srgbToLinear(g) + 0.0722 * srgbToLinear(b);
}

export function contrastRatio(hexA: string, hexB: string): number {
  const lA = relativeLuminance(hexA);
  const lB = relativeLuminance(hexB);
  const lighter = Math.max(lA, lB);
  const darker = Math.min(lA, lB);
  return (lighter + 0.05) / (darker + 0.05);
}

export function hexToOklch(hex: string): OklchColor {
  const [r8, g8, b8] = hexToRgb(hex);
  const r = srgbToLinear(r8);
  const g = srgbToLinear(g8);
  const b = srgbToLinear(b8);

  const l_ = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m_ = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s_ = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);

  const L = 0.2104542553 * l_ + 0.793617785 * m_ - 0.0040720468 * s_;
  const a = 1.9779984951 * l_ - 2.428592205 * m_ + 0.4505937099 * s_;
  const bOk = 0.0259040371 * l_ + 0.7827717662 * m_ - 0.808675766 * s_;

  const C = Math.hypot(a, bOk);
  let h = (Math.atan2(bOk, a) * 180) / Math.PI;
  if (h < 0) h += 360;

  return { l: Math.max(0, Math.min(1, L)), c: C, h: Number.isFinite(h) ? h : 0 };
}

function oklchToLinearRgb(color: OklchColor): [number, number, number] {
  const rad = (color.h * Math.PI) / 180;
  const a = color.c * Math.cos(rad);
  const bOk = color.c * Math.sin(rad);

  const l_ = color.l + 0.3963377774 * a + 0.2158037573 * bOk;
  const m_ = color.l - 0.1055613458 * a - 0.0638541728 * bOk;
  const s_ = color.l - 0.0894841775 * a - 1.291485548 * bOk;

  const l = l_ * l_ * l_;
  const m = m_ * m_ * m_;
  const s = s_ * s_ * s_;

  const r = +4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s;
  const g = -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s;
  const b = -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s;
  return [r, g, b];
}

function inSrgbGamut(rgb: [number, number, number]): boolean {
  const eps = 0.0005;
  return (
    rgb[0] >= -eps &&
    rgb[0] <= 1 + eps &&
    rgb[1] >= -eps &&
    rgb[1] <= 1 + eps &&
    rgb[2] >= -eps &&
    rgb[2] <= 1 + eps
  );
}

export function oklchToHex(color: OklchColor): string {
  const l = Math.max(0, Math.min(1, color.l));
  let lowC = 0;
  let highC = Math.max(0, color.c);
  let bestRgb = oklchToLinearRgb({ l, c: 0, h: color.h });

  if (inSrgbGamut(oklchToLinearRgb({ l, c: highC, h: color.h }))) {
    bestRgb = oklchToLinearRgb({ l, c: highC, h: color.h });
  } else {
    for (let i = 0; i < 14; i += 1) {
      const mid = (lowC + highC) / 2;
      const candidate = oklchToLinearRgb({ l, c: mid, h: color.h });
      if (inSrgbGamut(candidate)) {
        bestRgb = candidate;
        lowC = mid;
      } else {
        highC = mid;
      }
    }
  }

  return rgbToHex(linearToSrgb(bestRgb[0]), linearToSrgb(bestRgb[1]), linearToSrgb(bestRgb[2]));
}

function ensureContrastAgainst(
  fgHex: string,
  bgHex: string,
  minRatio: number,
  preferLight?: boolean,
): { hex: string; adjusted: boolean; ratio: number } {
  const initialRatio = contrastRatio(fgHex, bgHex);
  if (initialRatio >= minRatio) {
    return { hex: normalizeHex(fgHex), adjusted: false, ratio: initialRatio };
  }

  const fgOklch = hexToOklch(fgHex);
  const goLighter =
    preferLight ?? contrastRatio('#ffffff', bgHex) >= contrastRatio('#000000', bgHex);

  let lo = goLighter ? fgOklch.l : 0;
  let hi = goLighter ? 1 : fgOklch.l;
  let bestHex = goLighter ? '#ffffff' : '#09090b';

  // Binary search lightness in OKLCH keeping hue intact
  for (let i = 0; i < 20; i += 1) {
    const mid = (lo + hi) / 2;
    const candidate = oklchToHex({ l: mid, c: fgOklch.c * 0.85, h: fgOklch.h });
    const r = contrastRatio(candidate, bgHex);
    if (r >= minRatio) {
      bestHex = candidate;
      if (goLighter) {
        hi = mid;
      } else {
        lo = mid;
      }
    } else if (goLighter) {
      lo = mid;
    } else {
      hi = mid;
    }
  }

  if (contrastRatio(bestHex, bgHex) < minRatio) {
    const pureFallback =
      contrastRatio('#ffffff', bgHex) >= contrastRatio('#000000', bgHex) ? '#ffffff' : '#000000';
    // Fallback to neutral near-white / near-black tinted lightly toward the hue, else pure white/black
    const neutral = goLighter
      ? oklchToHex({ l: 0.985, c: 0.01, h: fgOklch.h })
      : oklchToHex({ l: 0.14, c: 0.015, h: fgOklch.h });
    bestHex =
      contrastRatio(neutral, bgHex) >= minRatio
        ? neutral
        : contrastRatio(bestHex, bgHex) >= contrastRatio(pureFallback, bgHex)
          ? bestHex
          : pureFallback;
  }

  return {
    hex: bestHex,
    adjusted: true,
    ratio: Number(contrastRatio(bestHex, bgHex).toFixed(2)),
  };
}

/** Words can sit on the background or on a card, so they must be readable on both. */
function withTextShades<T extends Record<'primary' | 'accent' | 'background' | 'surface', string>>(
  roles: T,
): T & { primaryText: string; accentText: string } {
  const readable = (hex: string) => {
    const harder =
      contrastRatio(hex, roles.background) < contrastRatio(hex, roles.surface)
        ? roles.background
        : roles.surface;
    return ensureContrastAgainst(hex, harder, 4.5).hex;
  };
  return { ...roles, primaryText: readable(roles.primary), accentText: readable(roles.accent) };
}

function pickBestOnColor(bgHex: string): { fg: string; preferLight: boolean } {
  const lightCandidate = '#ffffff';
  const darkCandidate = '#09090b';
  const useLight = contrastRatio(lightCandidate, bgHex) >= contrastRatio(darkCandidate, bgHex);
  return { fg: useLight ? lightCandidate : darkCandidate, preferLight: useLight };
}

/**
 * Pure OKLCH palette engine. Takes 1..6 brand hex colors and derives 3
 * WCAG AA contrast-guaranteed schemes (`light`, `dark`, `brand`), recording
 * every lightness adjustment for transparency in the UI.
 */
export function deriveBrandPalette(rawInputs: string[]): DerivedPalette {
  const inputs = z.array(HexColorSchema).min(1).max(6).parse(rawInputs);
  const primaryIn = inputs[0]!;
  const primaryOklch = hexToOklch(primaryIn);

  const secondaryIn =
    inputs[1] ??
    oklchToHex({
      l: Math.max(0.25, Math.min(0.75, primaryOklch.l)),
      c: Math.max(0.06, primaryOklch.c * 0.8),
      h: (primaryOklch.h + 35) % 360,
    });
  const accentIn =
    inputs[2] ??
    inputs[1] ??
    oklchToHex({
      l: Math.max(0.45, Math.min(0.72, primaryOklch.l)),
      c: Math.max(0.1, primaryOklch.c),
      h: (primaryOklch.h + 180) % 360,
    });

  const adjustments: ContrastAdjustment[] = [];

  const buildScheme = (
    schemeName: 'light' | 'dark' | 'brand',
    rawBg: string,
    rawSurface: string,
    rawText: string,
    rawMuted: string,
    rawBorder: string,
  ): ColorRoles => {
    const checkPair = (
      role: string,
      fg: string,
      bg: string,
      against: string,
      minRatio: number,
      preferLight?: boolean,
    ): string => {
      const res = ensureContrastAgainst(fg, bg, minRatio, preferLight);
      if (res.adjusted) {
        adjustments.push({
          scheme: schemeName,
          role,
          against,
          originalHex: fg,
          adjustedHex: res.hex,
          ratio: res.ratio,
          reason: `Adjusted in OKLCH to meet WCAG AA (${minRatio}:1) against ${against}.`,
        });
      }
      return res.hex;
    };

    const background = normalizeHex(rawBg);
    const surface = normalizeHex(rawSurface);
    const bgIsDark = relativeLuminance(background) < 0.35;

    const text = checkPair('text', rawText, background, 'background', 4.5, bgIsDark);
    const textOnSurface = checkPair('text', text, surface, 'surface', 4.5, relativeLuminance(surface) < 0.35);
    const textMuted = checkPair('textMuted', rawMuted, surface, 'surface', 4.5, relativeLuminance(surface) < 0.35);

    const primary = checkPair('primary', primaryIn, surface, 'surface', 3.0, relativeLuminance(surface) < 0.35);
    const secondary = checkPair('secondary', secondaryIn, surface, 'surface', 3.0, relativeLuminance(surface) < 0.35);
    const accent = checkPair('accent', accentIn, surface, 'surface', 3.0, relativeLuminance(surface) < 0.35);

    const onPrimaryChoice = pickBestOnColor(primary);
    const onAccentChoice = pickBestOnColor(accent);
    const onPrimary = checkPair('onPrimary', onPrimaryChoice.fg, primary, 'primary', 4.5, onPrimaryChoice.preferLight);
    const onAccent = checkPair('onAccent', onAccentChoice.fg, accent, 'accent', 4.5, onAccentChoice.preferLight);

    const positive = checkPair('positive', '#16a34a', surface, 'surface', 4.5, relativeLuminance(surface) < 0.35);
    const negative = checkPair('negative', '#dc2626', surface, 'surface', 4.5, relativeLuminance(surface) < 0.35);

    return withTextShades({
      primary,
      secondary,
      accent,
      background,
      surface,
      text: textOnSurface,
      textMuted,
      onPrimary,
      onAccent,
      border: normalizeHex(rawBorder),
      positive,
      negative,
    });
  };

  const light = buildScheme(
    'light',
    oklchToHex({ l: 0.985, c: 0.008, h: primaryOklch.h }),
    oklchToHex({ l: 0.955, c: 0.015, h: primaryOklch.h }),
    oklchToHex({ l: 0.18, c: 0.02, h: primaryOklch.h }),
    oklchToHex({ l: 0.42, c: 0.025, h: primaryOklch.h }),
    oklchToHex({ l: 0.87, c: 0.02, h: primaryOklch.h }),
  );

  const dark = buildScheme(
    'dark',
    oklchToHex({ l: 0.14, c: 0.02, h: primaryOklch.h }),
    oklchToHex({ l: 0.2, c: 0.025, h: primaryOklch.h }),
    oklchToHex({ l: 0.96, c: 0.01, h: primaryOklch.h }),
    oklchToHex({ l: 0.78, c: 0.02, h: primaryOklch.h }),
    oklchToHex({ l: 0.32, c: 0.03, h: primaryOklch.h }),
  );

  const brandBg = oklchToHex({
    l: Math.max(0.22, Math.min(0.45, primaryOklch.l)),
    c: Math.max(0.06, Math.min(0.24, primaryOklch.c)),
    h: primaryOklch.h,
  });
  const brandSurface = oklchToHex({
    l: Math.max(0.18, Math.min(0.38, hexToOklch(brandBg).l - 0.05)),
    c: Math.max(0.05, Math.min(0.22, primaryOklch.c)),
    h: primaryOklch.h,
  });
  const brand = buildScheme(
    'brand',
    brandBg,
    brandSurface,
    '#ffffff',
    oklchToHex({ l: 0.88, c: 0.02, h: primaryOklch.h }),
    oklchToHex({ l: 0.48, c: 0.05, h: primaryOklch.h }),
  );

  return {
    inputs,
    schemes: { light, dark, brand },
    adjustments,
  };
}
