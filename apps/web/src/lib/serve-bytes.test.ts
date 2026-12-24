import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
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
