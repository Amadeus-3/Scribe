import { Buffer } from 'node:buffer';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  MediaUploadValidationError,
  detectMimeFromBytes,
  processUploadedMedia,
  sanitizeSvg,
} from './upload';

describe('media upload validation & sanitization', () => {
  it('sniffs magic bytes rather than trusting file extensions', async () => {
    const pngBuffer = await sharp({
      create: { width: 16, height: 12, channels: 4, background: { r: 10, g: 80, b: 200, alpha: 1 } },
    })
      .png()
      .toBuffer();

    expect(detectMimeFromBytes(pngBuffer)).toBe('image/png');
    expect(detectMimeFromBytes(Buffer.from('not a real image'))).toBeNull();
    await expect(
      processUploadedMedia(Buffer.from('#!/bin/sh\necho pwn'), { allowedMimes: ['image/png'] }),
    ).rejects.toBeInstanceOf(MediaUploadValidationError);
  });

  it('re-encodes raster images to strip EXIF/metadata and extracts dimensions', async () => {
    const jpegWithExif = await sharp({
      create: { width: 32, height: 24, channels: 3, background: { r: 220, g: 50, b: 20 } },
    })
      .withExif({ IFD0: { Copyright: 'SECRET_GPS_TAG' } })
      .jpeg()
      .toBuffer();

    expect(jpegWithExif.toString('latin1')).toContain('SECRET_GPS_TAG');

    const processed = await processUploadedMedia(jpegWithExif);
    expect(processed.mimeType).toBe('image/jpeg');
    expect(processed.width).toBe(32);
    expect(processed.height).toBe(24);
    expect(processed.buffer.toString('latin1')).not.toContain('SECRET_GPS_TAG');
  });

  it('neutralizes malicious SVG payloads and rasterizes SVG logos on request', async () => {
    const maliciousSvg = `
      <!DOCTYPE svg [<!ENTITY xxe SYSTEM "file:///etc/passwd">]>
      <svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 100 100" onload="alert(1)">
        <script>fetch('https://evil.test')</script>
        <foreignObject width="50" height="50"><body><iframe src="https://evil.test"></iframe></body></foreignObject>
        <a xlink:href="https://evil.test/phish"><rect width="80" height="80" fill="#123456" /></a>
      </svg>
    `;

    const cleaned = sanitizeSvg(maliciousSvg);
    expect(cleaned).not.toMatch(/<script/i);
    expect(cleaned).not.toMatch(/<foreignObject/i);
    expect(cleaned).not.toMatch(/<!ENTITY/i);
    expect(cleaned).not.toMatch(/onload=/i);
    expect(cleaned).not.toMatch(/evil\.test/i);
    expect(cleaned).toContain('<rect');

    const processed = await processUploadedMedia(Buffer.from(maliciousSvg, 'utf8'), {
      rasterizeSvgWidth: 128,
    });
    expect(processed.mimeType).toBe('image/svg+xml');
    expect(processed.rasterizedLogo?.mimeType).toBe('image/png');
    expect(processed.rasterizedLogo?.width).toBe(128);
  });
});
