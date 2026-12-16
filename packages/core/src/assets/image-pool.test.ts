import sharp from 'sharp';
import { describe, expect, it } from 'vitest';
import { defaultBrandKitSnapshot } from '../brand/schemas';
import { buildImagePoolPrompt, deriveCropAspectRatio } from './image-pool';

describe('assets/image-pool', () => {
  it('enforces negative instructions (no text, logos, watermarks) in prompts', () => {
    const kit = defaultBrandKitSnapshot();
    const prompt = buildImagePoolPrompt('SaaS founders collaborating at a whiteboard', kit);
    expect(prompt.toLowerCase()).toContain('no text');
    expect(prompt.toLowerCase()).toContain('no logos');
    expect(prompt.toLowerCase()).toContain('no watermarks');
  });

  it('derives exact 4:5 (1080x1350) and 1:1 (1080x1080) crops from masters', async () => {
    const master = await sharp({
      create: { width: 1080, height: 1920, channels: 4, background: { r: 20, g: 50, b: 90, alpha: 1 } },
    })
      .png()
      .toBuffer();

    const fourFive = await deriveCropAspectRatio(master, '4:5');
    const square = await deriveCropAspectRatio(master, '1:1');

    const m1 = await sharp(fourFive).metadata();
    const m2 = await sharp(square).metadata();
    expect(m1.width).toBe(1080);
    expect(m1.height).toBe(1350);
    expect(m2.width).toBe(1080);
    expect(m2.height).toBe(1080);
  });
});
