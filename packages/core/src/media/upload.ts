import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import sharp, { type OutputInfo } from 'sharp';
import { z } from 'zod';
import { sanitizeSvg } from './svg-sanitizer';
import { MediaUploadValidationError } from './upload-error';

export { MediaUploadValidationError, sanitizeSvg };

export const FocalPointSchema = z.object({
  x: z.number().min(0).max(1),
  y: z.number().min(0).max(1),
});
export type FocalPoint = z.infer<typeof FocalPointSchema>;

export const MediaProvenanceSchema = z
  .object({
    provider: z.string().optional(),
    model: z.string().optional(),
    prompt: z.string().optional(),
    costUsd: z.number().nonnegative().optional(),
    uploadedById: z.string().optional(),
    sourceUrl: z.string().url().optional(),
    license: z.string().optional(),
    originalFilename: z.string().optional(),
    rasterizedFromSvg: z.boolean().optional(),
  })
  .passthrough();
export type MediaProvenance = z.infer<typeof MediaProvenanceSchema>;

export const MediaUploadMetaSchema = z.object({
  tags: z.array(z.string().trim().min(1).max(40)).max(20).default([]),
  description: z.string().trim().max(500).optional(),
  focalPoint: FocalPointSchema.optional(),
});

export type SniffedMediaMime =
  | 'image/png'
  | 'image/jpeg'
  | 'image/webp'
  | 'image/gif'
  | 'image/svg+xml'
  | 'application/pdf'
  | 'audio/mpeg'
  | 'audio/wav'
  | 'video/mp4'
  | 'font/woff2'
  | 'font/ttf'
  | 'font/otf';

/**
 * The most a person can send from the dashboard in one file. The web app's
 * request limit sits just above it and the reverse proxy's above that, so an
 * oversized file is always refused here or in the browser, with a message.
 */
export const MAX_UPLOAD_BYTES = 20 * 1024 * 1024;

/** The larger ones are for files Plurafold makes itself, which never pass through a form. */
const SIZE_CAPS_BYTES: Record<SniffedMediaMime, number> = {
  'image/png': MAX_UPLOAD_BYTES,
  'image/jpeg': MAX_UPLOAD_BYTES,
  'image/webp': MAX_UPLOAD_BYTES,
  'image/gif': MAX_UPLOAD_BYTES,
  'image/svg+xml': 2 * 1024 * 1024,
  'application/pdf': 100 * 1024 * 1024,
  'audio/mpeg': 50 * 1024 * 1024,
  'audio/wav': 50 * 1024 * 1024,
  'video/mp4': 250 * 1024 * 1024,
  'font/woff2': 10 * 1024 * 1024,
  'font/ttf': 10 * 1024 * 1024,
  'font/otf': 10 * 1024 * 1024,
};

const MIME_TO_EXT: Record<SniffedMediaMime, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/webp': 'webp',
  'image/gif': 'gif',
  'image/svg+xml': 'svg',
  'application/pdf': 'pdf',
  'audio/mpeg': 'mp3',
  'audio/wav': 'wav',
  'video/mp4': 'mp4',
  'font/woff2': 'woff2',
  'font/ttf': 'ttf',
  'font/otf': 'otf',
};

/**
 * The kind of file inside an ISO box ("....ftyp" + brand). Photos from phones
 * use the same box as MP4, so without this they were stored as videos.
 */
function isoBrand(bytes: Buffer): 'heic' | 'avif' | 'other' | null {
  if (bytes.byteLength < 12 || bytes.subarray(4, 8).toString('latin1') !== 'ftyp') return null;
  const brand = bytes.subarray(8, 12).toString('latin1');
  if (/^avi[fs]$/.test(brand)) return 'avif';
  return /^(?:hei[cxms]|hev[cxms]|mif1|msf1)$/.test(brand) ? 'heic' : 'other';
}

/**
 * Magic-byte MIME sniffer (never trusts filename extensions or Content-Type headers).
 */
export function detectMimeFromBytes(bytes: Buffer): SniffedMediaMime | null {
  if (bytes.byteLength < 4) return null;

  // PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    bytes.byteLength >= 8 &&
    bytes[0] === 0x89 &&
    bytes[1] === 0x50 &&
    bytes[2] === 0x4e &&
    bytes[3] === 0x47 &&
    bytes[4] === 0x0d &&
    bytes[5] === 0x0a &&
    bytes[6] === 0x1a &&
    bytes[7] === 0x0a
  ) {
    return 'image/png';
  }

  // JPEG: FF D8 FF
  if (bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff) {
    return 'image/jpeg';
  }

  // GIF87a / GIF89a
  if (
    bytes.byteLength >= 6 &&
    (bytes.subarray(0, 6).toString('ascii') === 'GIF87a' ||
      bytes.subarray(0, 6).toString('ascii') === 'GIF89a')
  ) {
    return 'image/gif';
  }

  // RIFF....WEBP or RIFF....WAVE
  if (bytes.byteLength >= 12 && bytes.subarray(0, 4).toString('ascii') === 'RIFF') {
    const fourCc = bytes.subarray(8, 12).toString('ascii');
    if (fourCc === 'WEBP') return 'image/webp';
    if (fourCc === 'WAVE') return 'audio/wav';
  }

  // PDF: %PDF-
  if (bytes.byteLength >= 5 && bytes.subarray(0, 5).toString('ascii') === '%PDF-') {
    return 'application/pdf';
  }

  // WOFF2: wOF2
  if (bytes.subarray(0, 4).toString('ascii') === 'wOF2') {
    return 'font/woff2';
  }

  // OTF: OTTO
  if (bytes.subarray(0, 4).toString('ascii') === 'OTTO') {
    return 'font/otf';
  }

  // TTF: 00 01 00 00
  if (bytes[0] === 0x00 && bytes[1] === 0x01 && bytes[2] === 0x00 && bytes[3] === 0x00) {
    return 'font/ttf';
  }

  // MP4 / ISO BMFF: ....ftyp
  const brand = isoBrand(bytes);
  if (brand) return brand === 'other' ? 'video/mp4' : null;

  // MP3: ID3 or frame sync
  if (
    bytes.subarray(0, 3).toString('ascii') === 'ID3' ||
    (bytes[0] === 0xff && ((bytes[1] ?? 0) & 0xe0) === 0xe0)
  ) {
    return 'audio/mpeg';
  }

  // SVG: XML text containing <svg (reject binary control chars)
  // Design tools put a comment with their name before the root element.
  const head = bytes
    .subarray(0, Math.min(bytes.byteLength, 4096))
    .toString('utf8')
    .replace(/<!--[\s\S]*?-->/g, '');
  if (/^\s*(?:<\?xml[\s\S]*?\?>\s*)?(?:<!DOCTYPE[\s\S]*?>\s*)?<svg[\s>]/i.test(head)) {
    return 'image/svg+xml';
  }

  return null;
}

export interface ProcessedUpload {
  buffer: Buffer;
  mimeType: string;
  ext: string;
  bytes: number;
  sha256: string;
  width?: number;
  height?: number;
  rasterizedLogo?: {
    buffer: Buffer;
    mimeType: 'image/png';
    ext: 'png';
    bytes: number;
    sha256: string;
    width: number;
    height: number;
  };
}

export async function processUploadedMedia(
  rawBytes: Buffer,
  options: {
    allowedMimes?: readonly SniffedMediaMime[];
    rasterizeSvgWidth?: number;
  } = {},
): Promise<ProcessedUpload> {
  if (rawBytes.byteLength === 0) {
    throw new MediaUploadValidationError('Uploaded file is empty.');
  }

  const sniffed = detectMimeFromBytes(rawBytes);
  if (!sniffed) {
    const photo = isoBrand(rawBytes);
    throw new MediaUploadValidationError(
      photo
        ? `${photo.toUpperCase()} photos are not supported. Save the photo as a JPEG and upload that.`
        : 'This type of file is not supported.',
    );
  }
  if (options.allowedMimes && !options.allowedMimes.includes(sniffed)) {
    throw new MediaUploadValidationError('This type of file cannot be used here.');
  }

  const maxBytes = SIZE_CAPS_BYTES[sniffed];
  if (rawBytes.byteLength > maxBytes) {
    throw new MediaUploadValidationError(
      `This file is too large. The size limit is ${Math.round(maxBytes / (1024 * 1024))} MB.`,
    );
  }

  if (sniffed === 'image/svg+xml') {
    const cleanSvg = sanitizeSvg(rawBytes.toString('utf8'));
    const buffer = Buffer.from(cleanSvg, 'utf8');
    const sha256 = createHash('sha256').update(buffer).digest('hex');
    let size: { width?: number; height?: number };
    try {
      const { width, height } = await sharp(buffer).metadata();
      size = { width, height };
    } catch {
      // Better refused now than failing every asset that uses it later.
      throw new MediaUploadValidationError(
        'This SVG could not be drawn. Export it again, or upload a PNG instead.',
      );
    }

    let rasterizedLogo: ProcessedUpload['rasterizedLogo'];
    if (options.rasterizeSvgWidth) {
      if (/<(?:text|tspan)[\s>]/.test(cleanSvg)) {
        // The server has no fonts, so the words would silently be missing.
        throw new MediaUploadValidationError(
          'This SVG contains live text. Turn the text into outlines in your design tool, or upload a PNG.',
        );
      }
      const pngResult = await sharp(buffer, { density: 300 })
        .resize({ width: options.rasterizeSvgWidth, withoutEnlargement: false })
        .png()
        .toBuffer({ resolveWithObject: true });
      rasterizedLogo = {
        buffer: pngResult.data,
        mimeType: 'image/png',
        ext: 'png',
        bytes: pngResult.data.byteLength,
        sha256: createHash('sha256').update(pngResult.data).digest('hex'),
        width: pngResult.info.width,
        height: pngResult.info.height,
      };
    }

    return {
      buffer,
      mimeType: 'image/svg+xml',
      ext: 'svg',
      bytes: buffer.byteLength,
      sha256,
      ...size,
      ...(rasterizedLogo ? { rasterizedLogo } : {}),
    };
  }

  // Re-encode raster images through sharp to strip EXIF/GPS and neutralize polyglots
  if (
    sniffed === 'image/png' ||
    sniffed === 'image/jpeg' ||
    sniffed === 'image/webp' ||
    sniffed === 'image/gif'
  ) {
    try {
      const pipeline = sharp(rawBytes).rotate();
      let result: { data: Buffer; info: OutputInfo };
      let outMime: SniffedMediaMime = sniffed;

      if (sniffed === 'image/jpeg') {
        result = await pipeline.jpeg({ quality: 92 }).toBuffer({ resolveWithObject: true });
      } else if (sniffed === 'image/webp') {
        result = await pipeline.webp({ quality: 92 }).toBuffer({ resolveWithObject: true });
      } else {
        // Normalize PNG and GIF to clean PNG so polyglots/frames can't hide
        outMime = 'image/png';
        result = await pipeline.png().toBuffer({ resolveWithObject: true });
      }

      return {
        buffer: result.data,
        mimeType: outMime,
        ext: MIME_TO_EXT[outMime],
        bytes: result.data.byteLength,
        sha256: createHash('sha256').update(result.data).digest('hex'),
        width: result.info.width,
        height: result.info.height,
      };
    } catch {
      throw new MediaUploadValidationError(
        'This picture could not be opened. It may be damaged. Save it again and retry.',
      );
    }
  }

  return {
    buffer: rawBytes,
    mimeType: sniffed,
    ext: MIME_TO_EXT[sniffed],
    bytes: rawBytes.byteLength,
    sha256: createHash('sha256').update(rawBytes).digest('hex'),
  };
}
