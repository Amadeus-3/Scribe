import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { getActor, loadGoogleFontCss, loadGoogleFontFile } = vi.hoisted(() => ({
  getActor: vi.fn(),
  loadGoogleFontCss: vi.fn(),
  loadGoogleFontFile: vi.fn(),
}));
vi.mock('@/lib/session', () => ({ getActor }));
vi.mock('@scribe/core', () => ({ loadGoogleFontCss, loadGoogleFontFile }));

import { fontCssHref } from '@/lib/brand-fonts';
import { GET as getCss } from './css/route';
import { GET as getFile } from './file/[...path]/route';

const css = (href: string) => getCss(new NextRequest(`http://localhost${href}`));
const file = (path: string) =>
  getFile(new NextRequest(`http://localhost/api/fonts/file/${path}`), {
    params: Promise.resolve({ path: path.split('/') }),
  });

beforeEach(() => {
  vi.resetAllMocks();
  getActor.mockResolvedValue({ kind: 'user' });
});

describe('brand fonts for the previews', () => {
  it('sends the fonts from our own address, so the page never contacts Google', async () => {
    loadGoogleFontCss.mockImplementation(
      async (family: string) =>
        `@font-face { font-family: '${family}'; font-display: block; src: url(https://fonts.gstatic.com/s/x/v1/x.woff2) format('woff2'); }`,
    );
    const res = await css(fontCssHref(['Bricolage Grotesque', 'Cairo']));
    const body = await res.text();
    expect(res.headers.get('content-type')).toContain('text/css');
    expect(res.headers.get('cache-control')).toContain('max-age');
    expect(body).toContain("'Bricolage Grotesque'");
    expect(body).toContain("'Cairo'");
    expect(body).toContain('url(/api/fonts/file/s/x/v1/x.woff2)');
    expect(body).toContain('font-display: swap');
    expect(body).not.toContain('https:');
  });

  it('leaves out a font Google does not have, and tries it again next time', async () => {
    loadGoogleFontCss.mockImplementation(async (family: string) => {
      if (family === 'House Font') throw new Error('HTTP 400');
      return `/* ${family} */`;
    });
    const res = await css(fontCssHref(['House Font', 'Inter']));
    expect(res.status).toBe(200);
    expect(await res.text()).toContain('/* Inter */');
    expect(res.headers.get('cache-control')).toBe('no-store');
  });

  it.each(['/api/fonts/css', '/api/fonts/css?family=', '/api/fonts/css?family=a%26b%3Dc'])(
    'refuses %s',
    async (href) => {
      expect((await css(href)).status).toBe(400);
      expect(loadGoogleFontCss).not.toHaveBeenCalled();
    },
  );

  it('sends a font file', async () => {
    loadGoogleFontFile.mockResolvedValue(Buffer.from('font'));
    const res = await file('s/inter/v20/abc-_1.woff2');
    expect(loadGoogleFontFile).toHaveBeenCalledWith(
      'https://fonts.gstatic.com/s/inter/v20/abc-_1.woff2',
    );
    expect(res.headers.get('content-type')).toBe('font/woff2');
    expect(await res.text()).toBe('font');
  });

  it.each(['s/../secret.woff2', 's/a.html', 'l/font', '@evil.example/a.woff2', 's//evil/a.woff2'])(
    'does not fetch %s',
    async (path) => {
      expect((await file(path)).status).toBe(404);
      expect(loadGoogleFontFile).not.toHaveBeenCalled();
    },
  );

  it('is only for people who are signed in', async () => {
    getActor.mockResolvedValue(null);
    expect((await css(fontCssHref(['Inter']))).status).toBe(401);
    expect((await file('s/inter/v20/a.woff2')).status).toBe(401);
    expect(loadGoogleFontCss).not.toHaveBeenCalled();
    expect(loadGoogleFontFile).not.toHaveBeenCalled();
  });
});
