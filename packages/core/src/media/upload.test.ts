import { Buffer } from 'node:buffer';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  MAX_UPLOAD_BYTES,
  MediaUploadValidationError,
  detectMimeFromBytes,
  processUploadedMedia,
  sanitizeSvg,
} from './upload';

describe('media upload validation & sanitization', () => {
  it('sniffs magic bytes rather than trusting file extensions', async () => {
    const pngBuffer = await sharp({
      create: {
        width: 16,
        height: 12,
        channels: 4,
        background: { r: 10, g: 80, b: 200, alpha: 1 },
      },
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

  // Each of these got through, or was rebuilt by, removing tags one pattern at a time.
  it.each([
    ['a namespaced script', '<s:script xmlns:s="http://www.w3.org/2000/svg">alert(1)</s:script>'],
    ['a tag rebuilt by removing another', '<scr<iframe></iframe>ipt>alert(1)</script>'],
    ['an event handler rebuilt the same way', '<rect o<iframe/>nload="alert(1)"/>'],
    ['an upper-case script', '<SCRIPT>alert(1)</SCRIPT>'],
    ['a script in CDATA', '<text><![CDATA[<script>alert(1)</script>]]></text>'],
    [
      'HTML hidden in metadata',
      '<metadata><b xmlns="http://www.w3.org/1999/xhtml"><script>alert(1)</script></b></metadata>',
    ],
    [
      'an animation that sets a link',
      '<a href="#x"><set attributeName="href" to="javascript:alert(1)"/></a>',
    ],
  ])('never lets %s through', (_name, payload) => {
    let cleaned = '';
    try {
      cleaned = sanitizeSvg(
        `<svg xmlns="http://www.w3.org/2000/svg">${payload}<path d="M0 0"/></svg>`,
      );
    } catch (e) {
      expect(e).toBeInstanceOf(MediaUploadValidationError);
      return;
    }
    expect(cleaned).not.toMatch(/<[^>]*script/i);
    expect(cleaned).not.toMatch(/<(iframe|set|a|b)\b/i);
    expect(cleaned).not.toMatch(/javascript:/i);
    expect(cleaned).toContain('<path d="M0 0"/>');
  });

  it('drops event handlers however they are written', () => {
    const cleaned = sanitizeSvg(
      `<svg xmlns="http://www.w3.org/2000/svg" onload="alert(1)"><rect
        ONCLICK='alert(2)' width="4" onmouseover = "alert(3)" fill="&quot; onload=&quot;alert(4)"/></svg>`,
    );
    expect(cleaned).not.toMatch(/\son\w+\s*=\s*["']/i);
    expect(cleaned).toContain('width="4"');
  });

  it('removes references to anything outside the file and keeps the ones inside it', () => {
    const cleaned =
      sanitizeSvg(`<svg xmlns="http://www.w3.org/2000/svg" xmlns:xlink="http://www.w3.org/1999/xlink">
      <defs><linearGradient id="g"><stop offset="0" stop-color="#fff"/></linearGradient><path id="p" d="M0 0"/></defs>
      <style>@import url(https://evil.test/a.css); .a{fill:url(https://evil.test/b)} .b{fill:#123456}</style>
      <use xlink:href="#p" fill="url(#g)"/>
      <use href="https://evil.test/c.svg#x"/>
      <image href="http://evil.test/d.png"/>
      <image href="data:image/svg+xml;base64,PHN2Zz4="/>
      <image href="data:image/png;base64,iVBORw0KGgo="/>
      <rect fill="url(//evil.test/e)" style="fill:\\75rl(https://evil.test/f)"/>
    </svg>`);
    expect(cleaned).not.toMatch(/evil\.test/);
    expect(cleaned).not.toContain('svg+xml');
    expect(cleaned).toContain('.b{fill:#123456}');
    expect(cleaned).toContain('href="#p"');
    expect(cleaned).toContain('fill="url(#g)"');
    expect(cleaned).toContain('data:image/png;base64,iVBORw0KGgo=');
  });

  it('refuses entities it cannot resolve instead of drawing the file wrong', () => {
    expect(() =>
      sanitizeSvg(
        `<!DOCTYPE svg [<!ENTITY x "javascript:alert(1)">]><svg xmlns="http://www.w3.org/2000/svg"><rect fill="&x;"/></svg>`,
      ),
    ).toThrow(MediaUploadValidationError);
    expect(
      sanitizeSvg(
        '<svg xmlns="http://www.w3.org/2000/svg"><title>R&amp;D &#60;b&#62;</title></svg>',
      ),
    ).toContain('<title>R&amp;D &lt;b&gt;</title>');
  });

  it('accepts what design tools really export', async () => {
    const illustrator = `<?xml version="1.0" encoding="utf-8"?>
<!-- Generator: Adobe Illustrator 27.0.0, SVG Export Plug-In . SVG Version: 6.00 Build 0)  -->
<!DOCTYPE svg PUBLIC "-//W3C//DTD SVG 1.1//EN" "http://www.w3.org/Graphics/SVG/1.1/DTD/svg11.dtd" [
  <!ENTITY ns_extend "http://ns.adobe.com/Extensibility/1.0/">
]>
<svg version="1.1" id="Layer_1" xmlns:x="&ns_extend;" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20" xml:space="preserve">
<style type="text/css"><![CDATA[ .st0{fill:#FF0000;} ]]></style>
<metadata><x:foo>bar</x:foo></metadata>
<switch><foreignObject requiredExtensions="&ns_extend;"></foreignObject><g><rect class="st0" width="40" height="20"/></g></switch>
</svg>`;
    const { mimeType, buffer, width, height } = await processUploadedMedia(
      Buffer.from(illustrator),
    );
    expect([mimeType, width, height]).toEqual(['image/svg+xml', 40, 20]);
    const { data } = await sharp(buffer).raw().toBuffer({ resolveWithObject: true });
    expect([data[0], data[1], data[2]]).toEqual([255, 0, 0]);
  });

  it('says so when an SVG cannot be read', async () => {
    for (const broken of [
      '<svg><g></svg>',
      '<svg',
      '<svg><rect width=4/></svg>',
      '<svg></svg><svg></svg>',
    ]) {
      await expect(processUploadedMedia(Buffer.from(broken))).rejects.toBeInstanceOf(
        MediaUploadValidationError,
      );
    }
  });

  it('does not take phone photos for videos', async () => {
    const boxed = (major: string, compatible = 'mif1') =>
      Buffer.from(`\0\0\0\x18ftyp${major}\0\0\0\0${compatible}`, 'latin1');
    for (const photo of [boxed('heic'), boxed('heix'), boxed('mif1', 'heic'), boxed('msf1')]) {
      expect(detectMimeFromBytes(photo)).toBeNull();
      await expect(processUploadedMedia(photo)).rejects.toThrow(/HEIC.*JPEG/);
    }
    expect(detectMimeFromBytes(boxed('avif'))).toBeNull();
    await expect(processUploadedMedia(boxed('avif'))).rejects.toThrow(/AVIF.*JPEG/);
    expect(detectMimeFromBytes(boxed('isom', 'mp42'))).toBe('video/mp4');
  });

  it('refuses a picture for its size only above the limit the dashboard states', async () => {
    const png = (bytes: number) => Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex')], bytes);
    await expect(processUploadedMedia(png(MAX_UPLOAD_BYTES + 1))).rejects.toThrow(/20 MB/);
    // Not a real picture, so it is refused all the same, but not for its size.
    await expect(processUploadedMedia(png(MAX_UPLOAD_BYTES))).rejects.toThrow(/damaged/);
  });
});
