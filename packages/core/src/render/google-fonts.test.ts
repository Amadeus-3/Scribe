import { mkdtemp, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGoogleFontCss, loadGoogleFontFile } from './google-fonts';

const fetchMock = vi.fn();
let cacheDir: string;

beforeEach(async () => {
  cacheDir = await mkdtemp(join(tmpdir(), 'fonts-test-'));
  vi.stubEnv('SCRIBE_FONT_CACHE_DIR', cacheDir);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  fetchMock.mockReset();
  await rm(cacheDir, { recursive: true, force: true });
});

describe('Google fonts', () => {
  it('asks for the weights the designs use and keeps the answer', async () => {
    fetchMock.mockImplementation(async () => new Response('/* latin */'));
    expect(await loadGoogleFontCss('IBM Plex Sans')).toBe('/* latin */');
    expect(await loadGoogleFontCss('IBM Plex Sans')).toBe('/* latin */');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(String(fetchMock.mock.calls[0]?.[0])).toBe(
      'https://fonts.googleapis.com/css2?family=IBM+Plex+Sans:wght@400;600;700;800&display=block',
    );
  });

  it('takes the default weight of a font that has no others', async () => {
    fetchMock
      .mockResolvedValueOnce(new Response('', { status: 400 }))
      .mockResolvedValueOnce(new Response('/* one weight */'));
    expect(await loadGoogleFontCss('Pacifico')).toBe('/* one weight */');
  });

  it.each([
    'https://evil.example/s/font.woff2',
    'http://fonts.gstatic.com/s/font.woff2',
    'https://fonts.gstatic.com.evil.example/s/font.woff2',
    'https://169.254.169.254/latest/meta-data',
  ])('never loads a font file from %s', async (href) => {
    await expect(loadGoogleFontFile(href)).rejects.toThrow(/Refusing/);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('gives everyone who asks at once the whole file, and keeps one copy', async () => {
    const font = 'x'.repeat(500_000);
    fetchMock.mockImplementation(async () => new Response(font));
    const href = 'https://fonts.gstatic.com/s/a/v1/b.woff2';
    const files = await Promise.all(Array.from({ length: 8 }, () => loadGoogleFontFile(href)));
    expect(files.every((bytes) => bytes.toString() === font)).toBe(true);
    expect(await readdir(cacheDir)).toHaveLength(1);
  });

  it('does not follow a redirect to somewhere else', async () => {
    fetchMock.mockResolvedValue(new Response('font'));
    await loadGoogleFontFile('https://fonts.gstatic.com/s/a/v1/a.woff2');
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ redirect: 'error' });
  });
});
