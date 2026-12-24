import { getPathMatch } from 'next/dist/shared/lib/router/utils/path-match';
import { NextRequest } from 'next/server';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { serveBytes } from './serve-bytes';

const request = (headers: Record<string, string> = {}) =>
  new NextRequest('https://scribe.test/api/media/1', { headers });

describe('serveBytes', () => {
  it('never lets an SVG open as a page of this site', () => {
    const svg = Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>');
    for (const response of [
      serveBytes(request(), svg, 'image/svg+xml'),
      serveBytes(request({ range: 'bytes=0-9' }), svg, 'image/svg+xml'),
      serveBytes(request(), svg, 'IMAGE/SVG+XML; charset=utf-8'),
    ]) {
      expect(response.headers.get('content-disposition')).toBe('attachment');
      expect(response.headers.get('x-content-type-options')).toBe('nosniff');
      expect(response.headers.get('content-security-policy')).toBe(
        "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
      );
    }
  });

  it('serves other files inline, with range support', async () => {
    const whole = serveBytes(request(), Buffer.from('0123456789'), 'video/mp4');
    expect(whole.headers.get('content-disposition')).toBeNull();
    expect(whole.headers.get('x-content-type-options')).toBe('nosniff');
    const part = serveBytes(
      request({ range: 'bytes=2-4' }),
      Buffer.from('0123456789'),
      'video/mp4',
    );
    expect([part.status, await part.text()]).toEqual([206, '234']);
  });
});

describe('site-wide security headers', () => {
  afterEach(() => vi.unstubAllEnvs());

  // Next keeps a header set in next.config over the one a route sets, so a policy
  // for every address would silently replace the stricter one files are sent with.
  it('leaves the content policy of files to the routes that send them', async () => {
    vi.stubEnv('NODE_ENV', 'production');
    vi.resetModules();
    const { default: config } = await import('../../next.config');
    const rules = (await config.headers?.()) ?? [];
    const policyFor = (path: string) =>
      rules
        .filter((rule) => getPathMatch(rule.source, { strict: true })(path))
        .flatMap((rule) => rule.headers)
        .filter((header) => header.key === 'Content-Security-Policy').length;

    expect(policyFor('/api/media/abc')).toBe(0);
    expect(policyFor('/api/client/token/media/abc')).toBe(0);
    for (const page of ['/', '/media', '/client/token', '/api/assets/abc/export']) {
      expect(policyFor(page), page).toBe(1);
    }
    // Loading the config pulls in Sentry, which is slow on a cold machine.
  }, 30_000);
});
