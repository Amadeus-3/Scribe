import sharp from 'sharp';

/**
 * Overlays a high-visibility diagonal "DRAFT — NOT APPROVED" watermark onto
 * unapproved image exports so unreviewed previews cannot be accidentally posted.
 */
export async function applyDraftWatermark(imageBytes: Buffer): Promise<Buffer> {
  const meta = await sharp(imageBytes).metadata();
  const width = Math.max(200, meta.width ?? 1080);
  const height = Math.max(200, meta.height ?? 1080);
  const fontSize = Math.max(32, Math.round(width * 0.065));

  const svg = Buffer.from(
    `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="rgba(15, 23, 42, 0.14)" />
      <g transform="translate(${Math.round(width / 2)}, ${Math.round(height / 2)}) rotate(-32)">
        <text x="0" y="0" text-anchor="middle" font-family="sans-serif" font-weight="800" font-size="${fontSize}" fill="rgba(255,255,255,0.72)" stroke="rgba(15,23,42,0.75)" stroke-width="2">DRAFT — NOT APPROVED</text>
      </g>
    </svg>`,
    'utf8',
  );

  return sharp(imageBytes)
    .composite([{ input: svg, top: 0, left: 0 }])
    .png()
    .toBuffer();
}
