import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import {
  buildPdfFromImages,
  buildStandaloneHtmlDocument,
  computeRenderHash,
  FakeRenderer,
} from './renderer';

describe('render/renderer', () => {
  it('computeRenderHash is deterministic regardless of key order and detects slot edits', () => {
    const h1 = computeRenderHash({
      templateId: 'carousel.bold-split.v1',
      brandKitVersion: 2,
      language: 'en',
      aspectRatio: '4:5',
      colorScheme: 'light',
      slotSpec: { headline: 'Pricing', body: 'Keep tiers simple' },
    });
    const h2 = computeRenderHash({
      templateId: 'carousel.bold-split.v1',
      brandKitVersion: 2,
      language: 'en',
      aspectRatio: '4:5',
      colorScheme: 'light',
      slotSpec: { body: 'Keep tiers simple', headline: 'Pricing' },
    });
    const h3 = computeRenderHash({
      templateId: 'carousel.bold-split.v1',
      brandKitVersion: 2,
      language: 'en',
      aspectRatio: '4:5',
      colorScheme: 'light',
      slotSpec: { headline: 'Pricing v2', body: 'Keep tiers simple' },
    });

    expect(h1).toBe(h2);
    expect(h1).not.toBe(h3);
  });

  it('wraps HTML in network-isolated CSP document without external URLs', () => {
    const doc = buildStandaloneHtmlDocument({
      bodyHtml: '<div>Hello</div>',
      width: 1080,
      height: 1350,
      title: 'Test <Slide>',
    });
    expect(doc).toContain("default-src 'none'");
    expect(doc).toContain('<title>Test &lt;Slide&gt;</title>');
    expect(doc).toContain('width: 1080px');
  });

  it('FakeRenderer skips cached renderHashes and emits multi-page PDF matching frame count', async () => {
    const renderer = new FakeRenderer();
    const first = await renderer.renderStills({
      assetId: 'ast_1',
      version: 1,
      producePdf: true,
      pdfTitle: 'Carousel PDF',
      frames: [
        { index: 0, renderHash: 'hash_0', html: '<div>0</div>', width: 1080, height: 1350 },
        { index: 1, renderHash: 'hash_1', html: '<div>1</div>', width: 1080, height: 1350 },
      ],
    });

    const slides = first.filter((f) => f.role === 'slide');
    const pdf = first.find((f) => f.role === 'pdf');
    expect(slides).toHaveLength(2);
    const firstSlide = slides[0];
    if (!firstSlide) throw new Error('Expected first slide');
    const meta = await sharp(firstSlide.bytes).metadata();
    expect(meta.width).toBe(1080);
    expect(meta.height).toBe(1350);

    if (!pdf) throw new Error('Expected PDF output');
    expect(pdf.bytes.subarray(0, 8).toString('ascii')).toContain('%PDF-1.4');
    expect(pdf.bytes.toString('latin1')).toContain('/Count 2');

    // Second run with slide 0 cached renders only slide 1
    const secondRenderer = new FakeRenderer();
    const second = await secondRenderer.renderStills({
      assetId: 'ast_1',
      version: 2,
      cachedHashes: new Set(['hash_0']),
      frames: [
        { index: 0, renderHash: 'hash_0', html: '<div>0</div>', width: 1080, height: 1350 },
        { index: 1, renderHash: 'hash_1_edited', html: '<div>1b</div>', width: 1080, height: 1350 },
      ],
    });
    expect(secondRenderer.renderedHashes).toEqual(['hash_1_edited']);
    expect(second).toHaveLength(1);
    expect(second[0]?.index).toBe(1);
  });

  it('buildPdfFromImages rejects empty frame lists', async () => {
    await expect(buildPdfFromImages([])).rejects.toThrow(/zero frames/i);
  });
});
