import type { Buffer } from 'node:buffer';
import type { PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import {
  getMediaFileBytes,
  updateMediaFileMetadata,
  uploadMediaFile,
  type MediaFileDTO,
} from '../media/media-service';
import type { MediaStorage } from '../media/storage';
import { MediaUploadValidationError, type SniffedMediaMime } from '../media/upload';
import { logger } from '../observability/logger';
import { fetchPublicUrl, type FetchPublicUrlOptions } from '../site-context/public-site-context';
import {
  assertBrandInScope,
  resolveScope,
  type ScopeNarrowing,
  type TenantScope,
} from '../tenancy/scope';
import {
  findSuggestionInScope,
  getOrDefaultBrandKitSnapshot,
  saveBrandKit,
  type BrandKitDTO,
} from './brand-kit-service';
import { BrandKitSuggestionPayloadSchema, LogoSetSchema } from './schemas';

/** Keeps a file out of the pictures the AI picks from. */
const LOGO_TAG = 'logo';
const LOGO_MIMES: readonly SniffedMediaMime[] = [
  'image/png',
  'image/jpeg',
  'image/webp',
  'image/gif',
  'image/svg+xml',
];
/** An SVG can be tiny on paper, so it is drawn large once instead of at its own size. */
const LOGO_WIDTH_PX = 1024;
const MAX_FOUND_LOGO_BYTES = 5 * 1024 * 1024;

export type BrandLogoSource = { bytes: Buffer; filename: string } | { mediaFileId: string };

/** Set a brand's logo from a new file or one in its library, or remove it with null. */
export async function setBrandLogo(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  brandId: string,
  source: BrandLogoSource | null,
  scope?: ScopeNarrowing,
): Promise<BrandKitDTO> {
  const brand = await assertBrandInScope(db, brandId, resolveScope(actor, scope));
  const tenant: TenantScope = { organizationId: brand.organizationId, brandId };
  // Checked before anything is stored, not only when the kit is saved.
  authorize(actor, 'brandKit.update', tenant);

  const logo = source ? await prepareLogoFile(db, storage, actor, brandId, source, tenant) : null;
  const current = await getOrDefaultBrandKitSnapshot(db, actor, brandId, tenant);
  return saveBrandKit(
    db,
    actor,
    brandId,
    {
      paletteColors: current.palette.inputs,
      logos: LogoSetSchema.parse({ primaryMediaFileId: logo?.id ?? null }),
    },
    tenant,
  );
}

/** Download a logo that a suggestion found on the brand's website, and use it. */
export async function setBrandLogoFromSuggestion(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  suggestionId: string,
  url: string,
  options: Pick<FetchPublicUrlOptions, 'fetchFn' | 'resolveHost'> = {},
  scope?: ScopeNarrowing,
): Promise<BrandKitDTO> {
  const tenant = resolveScope(actor, scope);
  authorize(actor, 'brandKit.update', tenant);
  const suggestion = await findSuggestionInScope(db, suggestionId, tenant);
  const { logoCandidates } = BrandKitSuggestionPayloadSchema.parse(suggestion.payload);
  if (!logoCandidates.some((candidate) => candidate.url === url)) {
    throw new MediaUploadValidationError('This logo is not part of this suggestion.');
  }

  const found = await fetchPublicUrl({
    ...options,
    url,
    maxBytes: MAX_FOUND_LOGO_BYTES,
    headers: { Accept: 'image/*', 'User-Agent': 'ScribeBrandExtractor/0.1' },
  }).catch((e: unknown) => {
    logger.warn(
      { suggestionId, errorMessage: e instanceof Error ? e.message : 'unknown' },
      'logo download failed',
    );
    return null;
  });
  if (!found) {
    throw new MediaUploadValidationError('The logo could not be downloaded from the website.');
  }
  const source = { bytes: found.bytes, filename: filenameOf(url) };
  return setBrandLogo(db, storage, actor, suggestion.brandId, source, tenant);
}

function filenameOf(url: string): string {
  const name = new URL(url).pathname.split('/').at(-1) || 'logo';
  try {
    return decodeURIComponent(name);
  } catch {
    return name; // A stray "%" in the address.
  }
}

async function prepareLogoFile(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  brandId: string,
  source: BrandLogoSource,
  tenant: TenantScope,
): Promise<MediaFileDTO> {
  let file: MediaFileDTO;
  if ('mediaFileId' in source) {
    const picked = await getMediaFileBytes(db, storage, actor, source.mediaFileId, tenant);
    if (picked.file.mimeType === 'image/svg+xml') {
      const filename = picked.file.description ?? 'logo.svg';
      return prepareLogoFile(db, storage, actor, brandId, { bytes: picked.body, filename }, tenant);
    }
    if (!picked.file.mimeType.startsWith('image/')) {
      throw new MediaUploadValidationError('This type of file cannot be used here.');
    }
    file = picked.file;
  } else {
    const uploaded = await uploadMediaFile(
      db,
      storage,
      actor,
      {
        brandId,
        bytes: source.bytes,
        source: 'UPLOAD',
        description: source.filename.slice(0, 500),
        tags: [LOGO_TAG],
        provenance: { originalFilename: source.filename },
        allowedMimes: LOGO_MIMES,
        rasterizeSvgWidth: LOGO_WIDTH_PX,
      },
      tenant,
    );
    file = uploaded.rasterizedLogo ?? uploaded.file;
  }
  // A picture that was already in the library comes back as it was, untagged.
  if (file.tags.includes(LOGO_TAG)) return file;
  return updateMediaFileMetadata(
    db,
    actor,
    file.id,
    { tags: [...file.tags.slice(0, 19), LOGO_TAG], description: file.description ?? undefined },
    tenant,
  );
}
