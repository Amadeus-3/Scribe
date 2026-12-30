import { loadGoogleFontCss, loadGoogleFontFile, logger, type BrandKitSnapshot } from '@scribe/core';
import { isRtlLanguage } from '@scribe/templates';

/** Google splits a font by script; inline only the scripts this language needs. */
export function subsetsFor(language: string): string[] {
  const base = language.toLowerCase().split(/[-_]/)[0] ?? 'en';
  const subsets = ['latin', 'latin-ext'];
  if (isRtlLanguage(language)) subsets.push(base === 'he' || base === 'yi' ? 'hebrew' : 'arabic');
  if (['ru', 'uk', 'bg', 'sr', 'mk', 'be'].includes(base)) subsets.push('cyrillic', 'cyrillic-ext');
  if (base === 'el') subsets.push('greek');
  if (base === 'vi') subsets.push('vietnamese');
  return subsets;
}

/** Split Google's stylesheet into its `@font-face` blocks for the wanted scripts. */
export function selectFontFaces(css: string, subsets: readonly string[]): string[] {
  return [...css.matchAll(/\/\*\s*([\w-]+)\s*\*\/\s*(@font-face\s*\{[^}]*\})/g)]
    .filter((match) => subsets.includes(match[1] ?? ''))
    .map((match) => match[2] ?? '');
}

async function inlineFamily(family: string, subsets: readonly string[]): Promise<string> {
  const css = await loadGoogleFontCss(family);
  const faces = await Promise.all(
    selectFontFaces(css, subsets).map(async (face) => {
      const href = face.match(/url\((https:[^)]+)\)/)?.[1];
      if (!href) return '';
      const bytes = await loadGoogleFontFile(href);
      return face.replace(
        /url\(https:[^)]+\)/,
        `url(data:font/woff2;base64,${bytes.toString('base64')})`,
      );
    }),
  );
  return faces.join('\n');
}

/**
 * `@font-face` rules with the brand's fonts inlined. A font that cannot be
 * loaded is skipped: the template falls back to a system font, and a slightly
 * different typeface is better than no asset.
 */
export async function loadBrandFontCss(
  typography: BrandKitSnapshot['typography'],
  language: string,
): Promise<string> {
  const families = new Set<string>();
  for (const font of [typography.heading, typography.body]) {
    if (font.source === 'google') families.add(font.family);
  }
  // The templates fall back to these by name (templates/layouts/shared.tsx).
  families.add(isRtlLanguage(language) ? 'Cairo' : 'Inter');

  const subsets = subsetsFor(language);
  const css = await Promise.all(
    [...families].map((family) =>
      inlineFamily(family, subsets).catch((err: unknown) => {
        logger.warn(
          { family, error: err instanceof Error ? err.message : 'unknown' },
          'brand font unavailable; rendering with a fallback',
        );
        return '';
      }),
    ),
  );
  return css.join('\n');
}
