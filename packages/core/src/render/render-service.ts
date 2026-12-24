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
import {
  CrossTenantAccessError,
  assertAssetInScope,
  resolveScope,
  type ScopeNarrowing,
  type TenantScope,
} from '../tenancy/scope';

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

/** A picture the page can carry inside itself. JPEG has no see-through areas. */
export async function toInlineImage(picture: Buffer, lossless: boolean): Promise<string> {
  const resized = sharp(picture).resize({
    width: MAX_INLINE_IMAGE_PX,
    height: MAX_INLINE_IMAGE_PX,
    fit: 'inside',
    withoutEnlargement: true,
  });
  const png = lossless || !(await sharp(picture).stats()).isOpaque;
  const bytes = await (png ? resized.png() : resized.jpeg({ quality: 90 })).toBuffer();
  return `data:image/${png ? 'png' : 'jpeg'};base64,${bytes.toString('base64')}`;
}

async function loadImageDataUri(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  mediaFileId: string,
  scope: TenantScope,
  lossless: boolean,
): Promise<string> {
  const { body } = await getMediaFileBytes(db, storage, actor, mediaFileId, scope);
  return toInlineImage(body, lossless);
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

/**
 * Everything needed to draw one exact version of an asset, or null if it moved
 * on (or is outside the actor's organisation, which looks the same). Pictures
 * and logos are read from the asset's own brand only.
 */
export async function loadRenderContext(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: { assetId: string; version: number; scope?: ScopeNarrowing },
): Promise<RenderContext | null> {
  const s = resolveScope(actor, args.scope);
  const asset = await getAsset(db, actor, args.assetId, s);
  if (!asset || asset.currentVersion !== args.version || asset.status !== 'RENDERING') return null;
  const tenant: TenantScope = { organizationId: s.organizationId, brandId: asset.brandId };

  const [brand, brandKit] = await Promise.all([
    db.brand.findUniqueOrThrow({ where: { id: asset.brandId }, select: { name: true } }),
    getOrDefaultBrandKitSnapshot(db, actor, asset.brandId, tenant),
  ]);

  const images: Record<string, string> = {};
  for (const id of collectImageIds(asset.spec)) {
    images[id] = await loadImageDataUri(db, storage, actor, id, tenant, false);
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
    logoDataUri: logoId ? await loadImageDataUri(db, storage, actor, logoId, tenant, true) : null,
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

/**
 * Store rendered files and attach them to the version they were drawn from.
 * The files go to the asset's own brand as recorded in the database; a
 * `brandId` that disagrees with it is refused like a missing asset.
 */
export async function saveRenderedOutputs(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  args: {
    assetId: string;
    brandId: string;
    version: number;
    outputs: readonly RenderedOutputInput[];
    scope?: ScopeNarrowing;
  },
): Promise<void> {
  const scoped = await assertAssetInScope(db, args.assetId, resolveScope(actor, args.scope));
  if (scoped.brandId !== args.brandId) throw new CrossTenantAccessError('Asset not found.');
  const tenant: TenantScope = { organizationId: scoped.organizationId, brandId: scoped.brandId };

  const rows: Array<{ role: string; index: number; mediaFileId: string; renderHash: string }> = [];
  for (const output of args.outputs) {
    const file = await storeRenderedMediaFile(
      db,
      storage,
      actor,
      {
        brandId: scoped.brandId,
        bytes: output.bytes,
        mimeType: output.mimeType,
        width: output.width ?? null,
        height: output.height ?? null,
        durationMs: output.durationMs ?? null,
        provenance: { provider: 'renderer', assetId: args.assetId, version: args.version },
      },
      tenant,
    );
    rows.push({
      role: output.role,
      index: output.index,
      mediaFileId: file.id,
      renderHash: output.renderHash,
    });
  }
  await recordAssetOutputs(db, args.assetId, args.version, rows, tenant);
}
