export const SLIDE_WIDTH_EMU = 12_192_000;
export const SLIDE_HEIGHT_EMU = 6_858_000;

export interface SlideBoxEmu {
  x: number;
  y: number;
  cx: number;
  cy: number;
}

export const SLIDE_GRID = {
  titleBanner: { x: 762_000, y: 457_200, cx: 10_668_000, cy: 1_143_000 },
  bodyMain: { x: 762_000, y: 1_828_800, cx: 10_668_000, cy: 4_114_800 },
  leftCol: { x: 762_000, y: 1_828_800, cx: 5_029_200, cy: 4_114_800 },
  rightCol: { x: 6_400_800, y: 1_828_800, cx: 5_029_200, cy: 4_114_800 },
  footer: { x: 762_000, y: 6_172_200, cx: 10_668_000, cy: 381_000 },
} as const satisfies Record<string, SlideBoxEmu>;

export function escapeXml(raw: string): string {
  return (
    raw
      // Not allowed in XML even when escaped: one of these makes the file unreadable.
      .replace(/[^\t\n\r\u0020-\uFFFD\u{10000}-\u{10FFFF}]/gu, '')
      .replaceAll('&', '&amp;')
      .replaceAll('<', '&lt;')
      .replaceAll('>', '&gt;')
      .replaceAll('"', '&quot;')
      .replaceAll("'", '&apos;')
  );
}

export function stripHexHash(hex: string, fallback = '0F172A'): string {
  const clean = hex.trim().replace(/^#/, '').toUpperCase();
  return /^[0-9A-F]{6}$/.test(clean) ? clean : fallback;
}
