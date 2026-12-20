import sharp from 'sharp';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../auth/authorize';
import type { BrandKitSnapshot } from '../brand/schemas';
import type { MediaStorage } from '../media/storage';
import { uploadMediaFile, type MediaFileDTO } from '../media/media-service';
import type { ScopeNarrowing } from '../tenancy/scope';

const FIXED_NEGATIVE_INSTRUCTIONS =
  'no text, no letters, no words, no typography, no logos, no watermarks, clean photography or illustration only';

export function buildImagePoolPrompt(
  conceptPrompt: string,
  brandKit: BrandKitSnapshot,
): string {
  const styleSuffix = brandKit.visualStyle.promptSuffix.trim();
  const donts = brandKit.visualStyle.dontList.join(', ');
  return [
    conceptPrompt.trim(),
    `Visual style: ${brandKit.visualStyle.imageryStyle}, ${styleSuffix}`,
    `STRICT EXCLUSIONS: ${FIXED_NEGATIVE_INSTRUCTIONS}${donts ? `, ${donts}` : ''}`,
  ].join('. ');
}

export async function deriveCropAspectRatio(
  masterBytes: Buffer,
  targetRatio: '1:1' | '4:5',
  focalPoint?: { x: number; y: number },
): Promise<Buffer> {
  const width = 1080;
  const height = targetRatio === '4:5' ? 1350 : 1080;
  return sharp(masterBytes)
    .resize(width, height, {
      fit: 'cover',
      position: focalPoint ? sharp.gravity.center : sharp.strategy.attention,
    })
    .png()
    .toBuffer();
}

export interface CampaignImagePoolEntry {
  prompt: string;
  master9x16: MediaFileDTO;
  master16x9: MediaFileDTO;
  derived4x5: MediaFileDTO;
  derived1x1: MediaFileDTO;
}

export interface ImageGeneratorFn {
  (prompt: string, aspectRatio: '9:16' | '16:9'): Promise<Buffer>;
}

/**
 * Generates shared campaign key-visual masters (`9:16` + `16:9`) and smart-crops
 * `4:5` + `1:1` variants directly in MediaFile storage so every campaign asset
 * shares one pool.
 */
export async function generateCampaignImagePool(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  options: {
    brandId: string;
    brandKit: BrandKitSnapshot;
    concepts: string[];
    generateImage: ImageGeneratorFn;
    scope?: ScopeNarrowing;
  },
): Promise<CampaignImagePoolEntry[]> {
  const pool: CampaignImagePoolEntry[] = [];

  for (const concept of options.concepts) {
    const prompt = buildImagePoolPrompt(concept, options.brandKit);
    const [raw9x16, raw16x9] = await Promise.all([
      options.generateImage(prompt, '9:16'),
      options.generateImage(prompt, '16:9'),
    ]);
    const [crop4x5, crop1x1] = await Promise.all([
      deriveCropAspectRatio(raw9x16, '4:5'),
      deriveCropAspectRatio(raw16x9, '1:1'),
    ]);

    const uploadVariant = async (bytes: Buffer, variantTag: string) =>
      (
        await uploadMediaFile(
          db,
          storage,
          actor,
          {
            brandId: options.brandId,
            bytes,
            source: 'GENERATED',
            tags: ['image-pool', variantTag],
            description: `${concept} (${variantTag})`,
            provenance: {
              provider: 'gemini-image',
              prompt,
            },
          },
          options.scope,
        )
      ).file;

    const [master9x16, master16x9, derived4x5, derived1x1] = await Promise.all([
      uploadVariant(raw9x16, '9:16'),
      uploadVariant(raw16x9, '16:9'),
      uploadVariant(crop4x5, '4:5'),
      uploadVariant(crop1x1, '1:1'),
    ]);

    pool.push({ prompt, master9x16, master16x9, derived4x5, derived1x1 });
  }

  return pool;
}
