import { Buffer } from 'node:buffer';
import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { toInlineImage } from './render-service';

const picture = (alpha: number) =>
  sharp({
    create: { width: 40, height: 50, channels: 4, background: { r: 200, g: 30, b: 30, alpha } },
  })
    .png()
    .toBuffer();

const decode = (uri: string) => sharp(Buffer.from(uri.split(',')[1] ?? '', 'base64'));

describe('toInlineImage', () => {
  it('keeps see-through areas see-through instead of turning them black', async () => {
    const { isOpaque } = await decode(await toInlineImage(await picture(0), false)).stats();
    expect(isOpaque).toBe(false);
  });

  it('sends photos as the much smaller JPEG, and logos without any loss', async () => {
    expect(await toInlineImage(await picture(1), false)).toMatch(/^data:image\/jpeg;base64,/);
    expect(await toInlineImage(await picture(1), true)).toMatch(/^data:image\/png;base64,/);
  });
});
