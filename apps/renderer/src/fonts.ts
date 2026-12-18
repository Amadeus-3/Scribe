import { createHash } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { logger, type BrandKitSnapshot } from '@scribe/core';
import { isRtlLanguage } from '@scribe/templates';

/** The only hosts this module ever contacts. The page itself has no network. */
const CSS_HOST = 'fonts.googleapis.com';
const FILE_HOST = 'fonts.gstatic.com';
const FETCH_TIMEOUT_MS = 10_000;
const MAX_FONT_BYTES = 2 * 1024 * 1024;
const WEIGHTS = [400, 600, 700, 800];

function cacheDir(): string {
  return process.env.SCRIBE_FONT_CACHE_DIR?.trim() || join(tmpdir(), 'scribe-fonts');
}

async function cached(key: string, load: () => Promise<Buffer>): Promise<Buffer> {
  const path = join(cacheDir(), createHash('sha256').update(key).digest('hex'));
  try {
    return await readFile(path);
  } catch {
    const bytes = await load();
    await mkdir(cacheDir(), { recursive: true });
    await writeFile(path, bytes);
    return bytes;
  }
}

async function fetchFrom(host: string, url: URL): Promise<Buffer> {
  if (url.protocol !== 'https:' || url.hostname !== host) {
    throw new Error(`Refusing to load a font from ${url.hostname}.`);
  }
  const res = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(FETCH_TIMEOUT_MS),
    // Google serves woff2 only to browsers it recognizes.
    headers: {
      'User-Agent': 'Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 Chrome/130.0 Safari/537.36',
    },
  });
  if (!res.ok) throw new Error(`Font request failed with HTTP ${res.status}`);
  const bytes = Buffer.from(await res.arrayBuffer());
  if (bytes.byteLength > MAX_FONT_BYTES) throw new Error('Font file is too large.');
  return bytes;
}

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
  const name = encodeURIComponent(family).replaceAll('%20', '+');
  const load = async (axis: string) => {
    const url = new URL(`https://${CSS_HOST}/css2?family=${name}${axis}&display=block`);
    return (await cached(url.href, () => fetchFrom(CSS_HOST, url))).toString('utf8');
  };
  // Families without these weights reject the request; their default still helps.
  const css = await load(`:wght@${WEIGHTS.join(';')}`).catch(() => load(''));

  const faces = await Promise.all(
    selectFontFaces(css, subsets).map(async (face) => {
      const href = face.match(/url\((https:[^)]+)\)/)?.[1];
      if (!href) return '';
      const bytes = await cached(href, () => fetchFrom(FILE_HOST, new URL(href)));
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
