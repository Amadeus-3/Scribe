import type { Buffer } from 'node:buffer';
import type { PrismaClient } from '@prisma/client';
import sharp from 'sharp';
import { getAsset, recordAssetOutputs, type AssetDetailDTO } from '../assets/asset-service';
import type { Actor } from '../auth/authorize';
import { getOrDefaultBrandKitSnapshot } from '../brand/brand-kit-service';
import type { BrandKitSnapshot } from '../brand/schemas';
import {
  getMediaFileBytes,
  storeRenderedMediaFile,
  type RenderedMimeType,
} from '../media/media-service';
import type { MediaStorage } from '../media/storage';
import type { TenantScope } from '../tenancy/scope';

export interface RenderContext {
  asset: AssetDetailDTO;
  brandName: string;
  brandKit: BrandKitSnapshot;
  /** MediaFile id -> data URI. The renderer has no network, so pictures travel inline. */
  images: Record<string, string>;
  logoDataUri: string | null;
}

/** Largest side of an inlined picture: the widest canvas needs no more. */
const MAX_INLINE_IMAGE_PX = 1920;

async function loadImageDataUri(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  mediaFileId: string,
  scope: TenantScope,
  keepAlpha: boolean,
): Promise<string> {
  const { body } = await getMediaFileBytes(db, storage, actor, mediaFileId, scope);
  const resized = sharp(body).resize({
    width: MAX_INLINE_IMAGE_PX,
    height: MAX_INLINE_IMAGE_PX,
    fit: 'inside',
    withoutEnlargement: true,
  });
  const bytes = keepAlpha
    ? await resized.png().toBuffer()
    : await resized.jpeg({ quality: 90 }).toBuffer();
  return `data:image/${keepAlpha ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`;
}

function collectImageIds(spec: AssetDetailDTO['spec']): string[] {
  const items: object[] =
    'scenes' in spec
      ? spec.scenes
      : 'frames' in spec
        ? spec.frames
        : 'slides' in spec
          ? spec.slides
          : [spec];
  const ids = items.flatMap((item) =>
    'imageId' in item && typeof item.imageId === 'string' ? [item.imageId] : [],
  );
  return [...new Set(ids)];
}

/** Everything needed to draw one exact version of an asset, or null if it moved on. */
export async function loadRenderContext(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: { assetId: string; version: number; scope: TenantScope },
): Promise<RenderContext | null> {
  const asset = await getAsset(db, actor, args.assetId, args.scope);
  if (!asset || asset.currentVersion !== args.version || asset.status !== 'RENDERING') return null;

  const [brand, brandKit] = await Promise.all([
    db.brand.findUniqueOrThrow({ where: { id: asset.brandId }, select: { name: true } }),
    getOrDefaultBrandKitSnapshot(db, actor, asset.brandId, args.scope),
  ]);

  const images: Record<string, string> = {};
  for (const id of collectImageIds(asset.spec)) {
    images[id] = await loadImageDataUri(db, storage, actor, id, args.scope, false);
  }
  const { logos } = brandKit;
  const dark = 'colorScheme' in asset.spec && asset.spec.colorScheme !== 'light';
  const logoId =
    (dark ? logos.onDarkMediaFileId : logos.onLightMediaFileId) ??
    logos.primaryMediaFileId ??
    logos.onLightMediaFileId ??
    logos.onDarkMediaFileId;

  return {
    asset,
    brandName: brand.name,
    brandKit,
    images,
    logoDataUri: logoId
      ? await loadImageDataUri(db, storage, actor, logoId, args.scope, true)
      : null,
  };
}

export interface RenderedOutputInput {
  role: string;
  index: number;
  renderHash: string;
  mimeType: RenderedMimeType;
  bytes: Buffer;
  width?: number;
  height?: number;
  durationMs?: number;
}

/** Store rendered files and attach them to the version they were drawn from. */
export async function saveRenderedOutputs(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: {
    assetId: string;
    brandId: string;
    version: number;
    outputs: readonly RenderedOutputInput[];
    scope: TenantScope;
  },
): Promise<void> {
  const rows: Array<{ role: string; index: number; mediaFileId: string; renderHash: string }> = [];
  for (const output of args.outputs) {
    const file = await storeRenderedMediaFile(
      db,
      storage,
      actor,
      {
        brandId: args.brandId,
        bytes: output.bytes,
        mimeType: output.mimeType,
        width: output.width ?? null,
        height: output.height ?? null,
        durationMs: output.durationMs ?? null,
        provenance: { provider: 'renderer', assetId: args.assetId, version: args.version },
      },
      args.scope,
    );
    rows.push({
      role: output.role,
      index: output.index,
      mediaFileId: file.id,
      renderHash: output.renderHash,
    });
  }
  await recordAssetOutputs(db, args.assetId, args.version, rows);
}
