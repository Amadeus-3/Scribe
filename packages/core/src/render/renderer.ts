import { createHash } from 'node:crypto';
import sharp from 'sharp';

export interface StillFrameInput {
  index: number;
  renderHash: string;
  html: string;
  width: number;
  height: number;
  /** Keep the page background see-through, for frames laid over a video. */
  transparent?: boolean;
}

export type RenderedOutputRole = 'slide' | 'cover' | 'pdf' | 'final_video' | 'preview';

export interface RenderedFile {
  role: RenderedOutputRole;
  index: number;
  renderHash: string;
  mimeType: string;
  bytes: Buffer;
  width: number;
  height: number;
  durationMs?: number;
}

export interface StillJob {
  assetId: string;
  version: number;
  frames: StillFrameInput[];
  producePdf?: boolean;
  pdfTitle?: string;
  /** Render hashes already stored for this asset version; matching frames are skipped. */
  cachedHashes?: ReadonlySet<string>;
}

export interface VideoJob {
  assetId: string;
  version: number;
  width: number;
  height: number;
  fps: number;
  durationMs: number;
  renderHash: string;
}

export interface Renderer {
  renderStills(job: StillJob): Promise<RenderedFile[]>;
  renderVideo(job: VideoJob): Promise<RenderedFile>;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const record = value as Record<string, unknown>;
  const keys = Object.keys(record).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(record[k])}`).join(',')}}`;
}

export function computeRenderHash(input: {
  templateId: string;
  brandKitVersion: number;
  language: string;
  aspectRatio: string;
  colorScheme: string;
  slotSpec: unknown;
  assetSha256s?: Record<string, string>;
}): string {
  return createHash('sha256').update(stableStringify(input)).digest('hex');
}

function escapeHtmlText(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

/**
 * Wraps already React-rendered markup into a standalone network-free HTML page.
 * External font URLs are forbidden here: any local fonts must be supplied as
 * data-URI or local-file `@font-face` CSS prepared by the renderer worker.
 */
export function buildStandaloneHtmlDocument(options: {
  bodyHtml: string;
  width: number;
  height: number;
  fontFaceCss?: string;
  title?: string;
}): string {
  const safeTitle = escapeHtmlText(options.title ?? 'Plurafold Render');
  const fontCss = options.fontFaceCss ?? '';
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8" />
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:; font-src data:;" />
<title>${safeTitle}</title>
<style>
${fontCss}
html, body {
  margin: 0;
  padding: 0;
  width: ${Math.max(1, Math.round(options.width))}px;
  height: ${Math.max(1, Math.round(options.height))}px;
  overflow: hidden;
  background: transparent;
}
* { box-sizing: border-box; }
</style>
</head>
<body>${options.bodyHtml}</body>
</html>`;
}

/** The same picture with an alpha channel, whether or not it had one. */
export function toRgbaPng(png: Buffer): Promise<Buffer> {
  return sharp(png).ensureAlpha().toColourspace('srgb').png({ compressionLevel: 3 }).toBuffer();
}

function pdfEscapeText(text: string): string {
  return text.replaceAll('\\', '\\\\').replaceAll('(', '\\(').replaceAll(')', '\\)');
}

/**
 * Builds a valid multi-page PDF 1.4 directly from raster slide images using
 * Sharp baseline JPEG streams (`/Filter /DCTDecode`) so every page preserves
 * the exact target pixel aspect ratio without needing external binaries.
 */
export async function buildPdfFromImages(
  frames: ReadonlyArray<{ imageBytes: Buffer; width: number; height: number }>,
  title = 'Plurafold Export',
): Promise<Buffer> {
  if (frames.length === 0) {
    throw new Error('Cannot build PDF from zero frames');
  }

  const objects: Array<{ id: number; body: Buffer }> = [];
  const nextId = (
    (n) => () =>
      n++
  )(1);

  const catalogId = nextId();
  const pagesId = nextId();
  const infoId = nextId();
  const pageIds: number[] = [];

  for (let i = 0; i < frames.length; i += 1) {
    const frame = frames[i];
    if (!frame) continue;
    const jpeg = await sharp(frame.imageBytes)
      .flatten({ background: '#ffffff' })
      .jpeg({ quality: 92, chromaSubsampling: '4:4:4' })
      .toBuffer();

    const meta = await sharp(jpeg).metadata();
    const imgW = meta.width ?? frame.width;
    const imgH = meta.height ?? frame.height;
    // Scale page points cleanly (~72 dpi equivalent preserving aspect ratio)
    const ptW = Number((imgW * 0.75).toFixed(2));
    const ptH = Number((imgH * 0.75).toFixed(2));

    const imageId = nextId();
    const contentId = nextId();
    const pageId = nextId();
    pageIds.push(pageId);

    const imgHeader = Buffer.from(
      `<< /Type /XObject /Subtype /Image /Width ${imgW} /Height ${imgH} /ColorSpace /DeviceRGB /BitsPerComponent 8 /Filter /DCTDecode /Length ${jpeg.length} >>\nstream\n`,
      'ascii',
    );
    const imgFooter = Buffer.from('\nendstream', 'ascii');
    objects.push({ id: imageId, body: Buffer.concat([imgHeader, jpeg, imgFooter]) });

    const drawCmd = `q ${ptW} 0 0 ${ptH} 0 0 cm /Im0 Do Q\n`;
    objects.push({
      id: contentId,
      body: Buffer.from(
        `<< /Length ${Buffer.byteLength(drawCmd, 'ascii')} >>\nstream\n${drawCmd}endstream`,
        'ascii',
      ),
    });

    objects.push({
      id: pageId,
      body: Buffer.from(
        `<< /Type /Page /Parent ${pagesId} 0 R /MediaBox [0 0 ${ptW} ${ptH}] /Resources << /XObject << /Im0 ${imageId} 0 R >> >> /Contents ${contentId} 0 R >>`,
        'ascii',
      ),
    });
  }

  objects.push({
    id: pagesId,
    body: Buffer.from(
      `<< /Type /Pages /Count ${pageIds.length} /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] >>`,
      'ascii',
    ),
  });
  objects.push({
    id: catalogId,
    body: Buffer.from(`<< /Type /Catalog /Pages ${pagesId} 0 R >>`, 'ascii'),
  });
  objects.push({
    id: infoId,
    body: Buffer.from(
      `<< /Title (${pdfEscapeText(title)}) /Producer (Plurafold Renderer) >>`,
      'ascii',
    ),
  });

  objects.sort((a, b) => a.id - b.id);

  const chunks: Buffer[] = [Buffer.from('%PDF-1.4\n%\xff\xff\xff\xff\n', 'binary')];
  const offsets: number[] = [0];
  let cursor = chunks[0]?.length ?? 0;

  for (const obj of objects) {
    offsets[obj.id] = cursor;
    const prefix = Buffer.from(`${obj.id} 0 obj\n`, 'ascii');
    const suffix = Buffer.from('\nendobj\n', 'ascii');
    chunks.push(prefix, obj.body, suffix);
    cursor += prefix.length + obj.body.length + suffix.length;
  }

  const xrefOffset = cursor;
  const maxId = objects[objects.length - 1]?.id ?? 0;
  const xrefLines = [`xref\n0 ${maxId + 1}\n0000000000 65535 f \n`];
  for (let id = 1; id <= maxId; id += 1) {
    const off = offsets[id] ?? 0;
    xrefLines.push(`${String(off).padStart(10, '0')} 00000 n \n`);
  }
  const trailer = `trailer\n<< /Size ${maxId + 1} /Root ${catalogId} 0 R /Info ${infoId} 0 R >>\nstartxref\n${xrefOffset}\n%%EOF\n`;
  chunks.push(Buffer.from(xrefLines.join('') + trailer, 'ascii'));
  return Buffer.concat(chunks);
}

/**
 * Deterministic test/dev renderer using Sharp so unit/integration tests never
 * launch headless Chromium or access the network.
 */
export class FakeRenderer implements Renderer {
  public renderedHashes: string[] = [];

  async renderStills(job: StillJob): Promise<RenderedFile[]> {
    const results: RenderedFile[] = [];
    const allFramesForPdf: Array<{ imageBytes: Buffer; width: number; height: number }> = [];

    for (const frame of job.frames) {
      if (job.cachedHashes?.has(frame.renderHash)) {
        continue;
      }
      this.renderedHashes.push(frame.renderHash);
      const pngBytes = await sharp({
        create: {
          width: frame.width,
          height: frame.height,
          channels: 4,
          background: { r: 24, g: 32, b: 56, alpha: 1 },
        },
      })
        .png()
        .toBuffer();

      results.push({
        role: job.frames.length === 1 ? 'cover' : 'slide',
        index: frame.index,
        renderHash: frame.renderHash,
        mimeType: 'image/png',
        bytes: pngBytes,
        width: frame.width,
        height: frame.height,
      });
      allFramesForPdf.push({ imageBytes: pngBytes, width: frame.width, height: frame.height });
    }

    if (job.producePdf && allFramesForPdf.length > 0) {
      const pdfBytes = await buildPdfFromImages(allFramesForPdf, job.pdfTitle ?? job.assetId);
      const firstFrame = job.frames[0];
      results.push({
        role: 'pdf',
        index: 0,
        renderHash: computeRenderHash({
          templateId: 'pdf',
          brandKitVersion: job.version,
          language: 'und',
          aspectRatio: 'doc',
          colorScheme: 'light',
          slotSpec: job.frames.map((f) => f.renderHash),
        }),
        mimeType: 'application/pdf',
        bytes: pdfBytes,
        width: firstFrame?.width ?? 1080,
        height: firstFrame?.height ?? 1350,
      });
    }

    return results;
  }

  async renderVideo(job: VideoJob): Promise<RenderedFile> {
    this.renderedHashes.push(job.renderHash);
    // Minimal ftyp/moov placeholder bytes for fake unit tests only.
    const fakeMp4 = Buffer.from(
      `\x00\x00\x00\x18ftypisom\x00\x00\x02\x00isomiso2avc1mp41${job.assetId}:${job.renderHash}`,
      'binary',
    );
    return {
      role: 'final_video',
      index: 0,
      renderHash: job.renderHash,
      mimeType: 'video/mp4',
      bytes: fakeMp4,
      width: job.width,
      height: job.height,
      durationMs: job.durationMs,
    };
  }
}
