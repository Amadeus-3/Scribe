import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { applyDraftWatermark, draftWatermarkSvg } from './watermark';

const SIZE = 1000;
const GREY = 128;

async function markedPixels() {
  const plain = await sharp({
    create: { width: SIZE, height: SIZE, channels: 3, background: { r: GREY, g: GREY, b: GREY } },
  })
    .png()
    .toBuffer();
  const { data, info } = await sharp(await applyDraftWatermark(plain))
    .greyscale()
    .raw()
    .toBuffer({ resolveWithObject: true });
  return (x: number, y: number) => data[(y * info.width + x) * info.channels] ?? 0;
}

describe('draft watermark', () => {
  it('needs no font, because the server that adds it has none', () => {
    expect(draftWatermarkSvg(SIZE, SIZE)).not.toMatch(/<text|font/i);
  });

  it('draws light letters with a dark edge across the middle, and only there', async () => {
    const at = await markedPixels();
    const background = at(5, 5);
    // Tilted lines: through the middle of the words, and well clear of them.
    const along = (offset: number) => {
      const counts = { light: 0, dark: 0 };
      for (let step = -400; step <= 400; step += 1) {
        const angle = (-32 * Math.PI) / 180;
        const x = Math.round(SIZE / 2 + step * Math.cos(angle) - offset * Math.sin(angle));
        const y = Math.round(SIZE / 2 + step * Math.sin(angle) + offset * Math.cos(angle));
        const value = at(x, y);
        if (value > background + 40) counts.light += 1;
        if (value < background - 20) counts.dark += 1;
      }
      return counts;
    };

    const words = along(0);
    expect(words.light).toBeGreaterThan(100);
    expect(words.dark).toBeGreaterThan(40);
    expect(along(150)).toEqual({ light: 0, dark: 0 });
  });
});
