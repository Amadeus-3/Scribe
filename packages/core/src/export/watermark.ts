import sharp from 'sharp';

/**
 * The letters as strokes on a 5 by 7 grid. The web server has no fonts, and SVG
 * text without a font draws nothing at all: the file would look finished.
 */
const LETTER_WIDTH = 5;
const LETTER_HEIGHT = 7;
const LETTER_STEP = 7;
const LETTERS: Readonly<Record<string, string>> = {
  A: 'M0 7L2.5 0L5 7M0.9 4.6H4.1',
  D: 'M0 0V7H2.5A2.5 2.5 0 0 0 5 4.5V2.5A2.5 2.5 0 0 0 2.5 0Z',
  E: 'M5 0H0V7H5M0 3.4H4',
  F: 'M0 7V0H5M0 3.4H4',
  N: 'M0 7V0L5 7V0',
  O: 'M2.5 0A2.5 2.5 0 0 1 5 2.5V4.5A2.5 2.5 0 0 1 0 4.5V2.5A2.5 2.5 0 0 1 2.5 0Z',
  P: 'M0 7V0H3A2 2 0 0 1 3 4H0',
  R: 'M0 7V0H3A2 2 0 0 1 3 4H0M2.6 4L5 7',
  T: 'M0 0H5M2.5 0V7',
  V: 'M0 0L2.5 7L5 0',
  '—': 'M0 3.5H5',
};
const WORDS = [...'DRAFT — NOT APPROVED'];
const WORDS_WIDTH = (WORDS.length - 1) * LETTER_STEP + LETTER_WIDTH;

export function draftWatermarkSvg(width: number, height: number): string {
  const scale = (width * 0.85) / WORDS_WIDTH;
  const letters = WORDS.map((letter, index) => {
    const path = LETTERS[letter];
    return path ? `<path transform="translate(${index * LETTER_STEP} 0)" d="${path}"/>` : '';
  }).join('');
  // Dark under light, so the words show on any picture.
  return `<svg width="${width}" height="${height}" xmlns="http://www.w3.org/2000/svg">
      <rect width="100%" height="100%" fill="rgb(15,23,42)" fill-opacity="0.14"/>
      <g transform="translate(${width / 2} ${height / 2}) rotate(-32) scale(${scale}) translate(${-WORDS_WIDTH / 2} ${-LETTER_HEIGHT / 2})" fill="none" stroke-linecap="round" stroke-linejoin="round">
        <g stroke="rgb(15,23,42)" stroke-width="2.1" opacity="0.75">${letters}</g>
        <g stroke="rgb(255,255,255)" stroke-width="1.4" opacity="0.85">${letters}</g>
      </g>
    </svg>`;
}

/**
 * Overlays a high-visibility diagonal "DRAFT — NOT APPROVED" watermark onto
 * unapproved image exports so unreviewed previews cannot be accidentally posted.
 */
export async function applyDraftWatermark(imageBytes: Buffer): Promise<Buffer> {
  const meta = await sharp(imageBytes).metadata();
  const width = Math.max(200, meta.width ?? 1080);
  const height = Math.max(200, meta.height ?? 1080);

  return sharp(imageBytes)
    .composite([{ input: Buffer.from(draftWatermarkSvg(width, height), 'utf8'), top: 0, left: 0 }])
    .png()
    .toBuffer();
}
