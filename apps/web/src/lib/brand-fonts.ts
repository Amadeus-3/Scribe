import type { BrandKitSnapshot } from '@scribe/core';

/**
 * The fonts a design preview needs: the brand's own, and the two the designs
 * fall back to (templates/layouts/shared.tsx). The browser only downloads the
 * files the page really uses.
 */
export function previewFontFamilies({
  heading,
  body,
}: Pick<BrandKitSnapshot['typography'], 'heading' | 'body'>): string[] {
  const own = [heading, body].flatMap((font) => (font.source === 'google' ? [font.family] : []));
  return [...new Set([...own, 'Inter', 'Cairo'])];
}

/** Our own copy of the stylesheet, so a visitor's browser never contacts Google. */
export function fontCssHref(families: readonly string[]): string {
  return `/api/fonts/css?${new URLSearchParams(families.map((family) => ['family', family]))}`;
}
