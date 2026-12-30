import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

/** The only hosts this module ever contacts. */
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
    // Renamed into place, so nobody who asks meanwhile reads half a file.
    const unfinished = `${path}.${randomUUID()}`;
    await writeFile(unfinished, bytes);
    await rename(unfinished, path);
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

/** Google's stylesheet for a font family, in the weights the designs use. */
export async function loadGoogleFontCss(family: string): Promise<string> {
  const name = encodeURIComponent(family).replaceAll('%20', '+');
  const load = async (axis: string) => {
    const url = new URL(`https://${CSS_HOST}/css2?family=${name}${axis}&display=block`);
    return (await cached(url.href, () => fetchFrom(CSS_HOST, url))).toString('utf8');
  };
  // Families without these weights reject the request; their default still helps.
  return load(`:wght@${WEIGHTS.join(';')}`).catch(() => load(''));
}

/** A font file named in one of those stylesheets. */
export async function loadGoogleFontFile(href: string): Promise<Buffer> {
  return cached(href, () => fetchFrom(FILE_HOST, new URL(href)));
}
