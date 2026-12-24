import { Buffer } from 'node:buffer';
import { createHash } from 'node:crypto';
import type { MediaFile, MediaSource, Prisma, PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import { LogoSetSchema } from '../brand/schemas';
import { UserFacingError } from '../domain/user-facing-error';
import {
  CrossTenantAccessError,
  articleWhere,
  assertBrandInScope,
  assertMediaFileInScope,
  mediaFileWhere,
  resolveScope,
  scopeFor,
  type ScopeNarrowing,
} from '../tenancy/scope';
import { buildMediaStorageKey, type MediaStorage } from './storage';
import {
  FocalPointSchema,
  MediaProvenanceSchema,
  MediaUploadMetaSchema,
  processUploadedMedia,
  type FocalPoint,
  type MediaProvenance,
  type SniffedMediaMime,
} from './upload';

export interface MediaFileDTO {
  id: string;
  organizationId: string;
  brandId: string | null;
  storageKey: string;
  mimeType: string;
  bytes: number;
  sha256: string;
  width: number | null;
  height: number | null;
  durationMs: number | null;
  source: MediaSource;
  provenance: MediaProvenance;
  tags: string[];
  description: string | null;
  focalPoint: FocalPoint | null;
  createdAt: Date;
}

export class MediaFileReferencedError extends UserFacingError {
  constructor(message: string) {
    super(message);
    this.name = 'MediaFileReferencedError';
  }
}

function toMediaFileDTO(row: MediaFile): MediaFileDTO {
  const provenance = MediaProvenanceSchema.safeParse(row.provenance);
  const focalPoint = row.focalPoint ? FocalPointSchema.safeParse(row.focalPoint) : null;
  return {
    id: row.id,
    organizationId: row.organizationId,
    brandId: row.brandId,
    storageKey: row.storageKey,
    mimeType: row.mimeType,
    bytes: row.bytes,
    sha256: row.sha256,
    width: row.width,
    height: row.height,
    durationMs: row.durationMs,
    source: row.source,
    provenance: provenance.success ? provenance.data : {},
    tags: row.tags,
    description: row.description,
    focalPoint: focalPoint?.success ? focalPoint.data : null,
    createdAt: row.createdAt,
  };
}

export async function uploadMediaFile(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  input: {
    brandId: string;
    bytes: Buffer;
    source: MediaSource;
    provenance?: MediaProvenance;
    tags?: string[];
    description?: string;
    focalPoint?: FocalPoint;
    durationMs?: number | null;
    allowedMimes?: readonly SniffedMediaMime[];
    rasterizeSvgWidth?: number;
  },
  scope?: ScopeNarrowing,
): Promise<{ file: MediaFileDTO; rasterizedLogo?: MediaFileDTO }> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'media.upload', s);
  const brand = await assertBrandInScope(db, input.brandId, s);
  authorize(actor, 'media.upload', {
    organizationId: brand.organizationId,
    brandId: brand.id,
  });

  const meta = MediaUploadMetaSchema.parse({
    tags: input.tags ?? [],
    description: input.description,
    focalPoint: input.focalPoint,
  });
  const provenance = MediaProvenanceSchema.parse({
    ...(input.provenance ?? {}),
    uploadedById: input.provenance?.uploadedById ?? actor.id,
  });

  const processed = await processUploadedMedia(input.bytes, {
    allowedMimes: input.allowedMimes,
    rasterizeSvgWidth: input.rasterizeSvgWidth,
  });

  const storageKey = buildMediaStorageKey({
    organizationId: brand.organizationId,
    brandId: brand.id,
    sha256: processed.sha256,
    ext: processed.ext,
  });

  await storage.put({
    key: storageKey,
    body: processed.buffer,
    contentType: processed.mimeType,
  });

  let rasterizedStorageKey: string | null = null;
  if (processed.rasterizedLogo) {
    rasterizedStorageKey = buildMediaStorageKey({
      organizationId: brand.organizationId,
      brandId: brand.id,
      sha256: processed.rasterizedLogo.sha256,
      ext: 'png',
    });
    await storage.put({
      key: rasterizedStorageKey,
      body: processed.rasterizedLogo.buffer,
      contentType: 'image/png',
    });
  }

  return db.$transaction(async (tx) => {
    const existing = await tx.mediaFile.findUnique({ where: { storageKey } });
    const file =
      existing ??
      (await tx.mediaFile.create({
        data: {
          organizationId: brand.organizationId,
          brandId: brand.id,
          storageKey,
          mimeType: processed.mimeType,
          bytes: processed.bytes,
          sha256: processed.sha256,
          width: processed.width ?? null,
          height: processed.height ?? null,
          durationMs: input.durationMs ?? null,
          source: input.source,
          provenance: provenance as Prisma.InputJsonValue,
          tags: meta.tags,
          description: meta.description ?? null,
          ...(meta.focalPoint ? { focalPoint: meta.focalPoint as Prisma.InputJsonValue } : {}),
        },
      }));

    if (!existing) {
      await recordAudit(tx, {
        ...auditActorFields(actor),
        action: 'media.uploaded',
        entityType: 'MediaFile',
        entityId: file.id,
        organizationId: brand.organizationId,
        brandId: brand.id,
        metadata: {
          mimeType: file.mimeType,
          bytes: file.bytes,
          source: file.source,
          sha256: file.sha256,
        },
      });
    }

    let rasterizedLogo: MediaFileDTO | undefined;
    if (processed.rasterizedLogo && rasterizedStorageKey) {
      const existingRaster = await tx.mediaFile.findUnique({
        where: { storageKey: rasterizedStorageKey },
      });
      const rasterRow =
        existingRaster ??
        (await tx.mediaFile.create({
          data: {
            organizationId: brand.organizationId,
            brandId: brand.id,
            storageKey: rasterizedStorageKey,
            mimeType: 'image/png',
            bytes: processed.rasterizedLogo.bytes,
            sha256: processed.rasterizedLogo.sha256,
            width: processed.rasterizedLogo.width,
            height: processed.rasterizedLogo.height,
            source: input.source,
            provenance: {
              ...provenance,
              rasterizedFromSvg: true,
            } as Prisma.InputJsonValue,
            tags: [...meta.tags, 'logo-raster'],
            description: meta.description ?? null,
          },
        }));
      rasterizedLogo = toMediaFileDTO(rasterRow);
    }

    return {
      file: toMediaFileDTO(file),
      ...(rasterizedLogo ? { rasterizedLogo } : {}),
    };
  });
}

const RENDERED_EXTENSIONS = {
  'image/png': 'png',
  'application/pdf': 'pdf',
  'video/mp4': 'mp4',
  'application/x-subrip': 'srt',
  'text/vtt': 'vtt',
} as const;
export type RenderedMimeType = keyof typeof RENDERED_EXTENSIONS;

/**
 * Store a file our own renderer produced. Unlike an upload it is not sniffed or
 * re-encoded: the bytes never came from outside, and subtitles have no magic
 * number to sniff. Never route user or web content through here.
 */
export async function storeRenderedMediaFile(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  input: {
    brandId: string;
    bytes: Buffer;
    mimeType: RenderedMimeType;
    width: number | null;
    height: number | null;
    durationMs: number | null;
    provenance: MediaProvenance;
  },
  scope?: ScopeNarrowing,
): Promise<MediaFileDTO> {
  const brand = await assertBrandInScope(db, input.brandId, resolveScope(actor, scope));
  authorize(actor, 'media.upload', { organizationId: brand.organizationId, brandId: brand.id });

  const sha256 = createHash('sha256').update(input.bytes).digest('hex');
  const storageKey = buildMediaStorageKey({
    organizationId: brand.organizationId,
    brandId: brand.id,
    sha256,
    ext: RENDERED_EXTENSIONS[input.mimeType],
  });
  await storage.put({ key: storageKey, body: input.bytes, contentType: input.mimeType });

  return db.$transaction(async (tx) => {
    const existing = await tx.mediaFile.findUnique({ where: { storageKey } });
    if (existing) return toMediaFileDTO(existing);
    const file = await tx.mediaFile.create({
      data: {
        organizationId: brand.organizationId,
        brandId: brand.id,
        storageKey,
        mimeType: input.mimeType,
        bytes: input.bytes.byteLength,
        sha256,
        width: input.width,
        height: input.height,
        durationMs: input.durationMs,
        source: 'RENDERED',
        provenance: MediaProvenanceSchema.parse(input.provenance) as Prisma.InputJsonValue,
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'media.rendered',
      entityType: 'MediaFile',
      entityId: file.id,
      organizationId: brand.organizationId,
      brandId: brand.id,
      metadata: { mimeType: file.mimeType, bytes: file.bytes },
    });
    return toMediaFileDTO(file);
  });
}

export async function listBrandMediaFiles(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  options: { source?: MediaSource; tag?: string } = {},
  scope?: ScopeNarrowing,
): Promise<MediaFileDTO[]> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'media.read', s);
  await assertBrandInScope(db, brandId, s);
  const rows = await db.mediaFile.findMany({
    where: {
      ...mediaFileWhere({ organizationId: s.organizationId, brandId }),
      ...(options.source ? { source: options.source } : {}),
      ...(options.tag ? { tags: { has: options.tag } } : {}),
    },
    orderBy: { createdAt: 'desc' },
  });
  return rows.map(toMediaFileDTO);
}

export async function getMediaFile(
  db: PrismaClient,
  actor: Actor,
  id: string,
  scope?: ScopeNarrowing,
): Promise<MediaFileDTO | null> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'media.read', s);
  const row = await db.mediaFile.findFirst({
    where: { id, ...mediaFileWhere(s) },
  });
  return row ? toMediaFileDTO(row) : null;
}

export async function getMediaFileBytes(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  id: string,
  scope?: ScopeNarrowing,
): Promise<{ file: MediaFileDTO; body: Buffer }> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'media.read', s);
  const scoped = await assertMediaFileInScope(db, id, s);
  authorize(actor, 'media.read', {
    organizationId: scoped.organizationId,
    ...(scoped.brandId ? { brandId: scoped.brandId } : {}),
  });

  const row = await db.mediaFile.findUnique({ where: { id } });
  if (!row) {
    throw new CrossTenantAccessError('Media file not found.');
  }
  const obj = await storage.get(row.storageKey);
  if (!obj) {
    throw new Error('Media object is missing from storage.');
  }
  return { file: toMediaFileDTO(row), body: obj.body };
}

export async function updateMediaFileMetadata(
  db: PrismaClient,
  actor: Actor,
  id: string,
  rawMeta: unknown,
  scope?: ScopeNarrowing,
): Promise<MediaFileDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'media.upload', s);
  const meta = MediaUploadMetaSchema.parse(rawMeta);
  return db.$transaction(async (tx) => {
    const scoped = await assertMediaFileInScope(tx, id, s);
    authorize(actor, 'media.upload', {
      organizationId: scoped.organizationId,
      ...(scoped.brandId ? { brandId: scoped.brandId } : {}),
    });
    const updated = await tx.mediaFile.update({
      where: { id },
      data: {
        tags: meta.tags,
        description: meta.description ?? null,
        ...(meta.focalPoint ? { focalPoint: meta.focalPoint as Prisma.InputJsonValue } : {}),
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'media.updated',
      entityType: 'MediaFile',
      entityId: id,
      organizationId: scoped.organizationId,
      ...(scoped.brandId ? { brandId: scoped.brandId } : {}),
      metadata: { tags: meta.tags },
    });
    return toMediaFileDTO(updated);
  });
}

export async function deleteMediaFile(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
  id: string,
  options: { checkExtraReferences?: (mediaFileId: string) => Promise<boolean> } = {},
  scope?: ScopeNarrowing,
): Promise<void> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'media.delete', s);
  const scoped = await assertMediaFileInScope(db, id, s);
  authorize(actor, 'media.delete', {
    organizationId: scoped.organizationId,
    ...(scoped.brandId ? { brandId: scoped.brandId } : {}),
  });

  const [heroRefs, inlineRefs, extraReferenced] = await Promise.all([
    db.article.count({ where: { heroMediaFileId: id } }),
    db.articleImage.count({ where: { mediaFileId: id } }),
    options.checkExtraReferences ? options.checkExtraReferences(id) : Promise.resolve(false),
  ]);
  if (heroRefs > 0 || inlineRefs > 0 || extraReferenced) {
    throw new MediaFileReferencedError(
      'This file is still used in an article or a finished asset, so it cannot be deleted.',
    );
  }
  // Without the file, nothing with a logo on it could be drawn any more.
  if (scoped.brandId) {
    const kit = await db.brandKit.findUnique({
      where: { brandId: scoped.brandId },
      select: { logos: true },
    });
    const logos = LogoSetSchema.safeParse(kit?.logos);
    if (logos.success && Object.values(logos.data).includes(id)) {
      throw new MediaFileReferencedError(
        'This file is the brand logo. Choose another logo in the brand kit first.',
      );
    }
  }

  const deleted = await db.$transaction(async (tx) => {
    const row = await tx.mediaFile.delete({ where: { id } });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'media.deleted',
      entityType: 'MediaFile',
      entityId: id,
      organizationId: scoped.organizationId,
      ...(scoped.brandId ? { brandId: scoped.brandId } : {}),
      metadata: { storageKey: row.storageKey },
    });
    return row;
  });

  await storage.delete(deleted.storageKey);
}

/**
 * Idempotently migrate legacy base64 Article / ArticleImage payloads into MediaFile
 * object storage and verify byte round-trip SHA-256 digests.
 *
 * Runs for the actor's organisation only (use `systemActorFor(org)` per
 * organisation): one tenant's run never reads or rewrites another's articles.
 */
export async function backfillArticleImagesToStorage(
  db: PrismaClient,
  storage: MediaStorage,
  actor: Actor,
): Promise<{ heroesMigrated: number; inlineMigrated: number }> {
  const s = scopeFor(actor);
  authorize(actor, 'media.upload', s);
  let heroesMigrated = 0;
  let inlineMigrated = 0;

  const articles = await db.article.findMany({
    where: {
      ...articleWhere(s),
      heroMediaFileId: null,
      imageDataBase64: { not: null },
      imageMimeType: { not: null },
    },
    include: { site: { select: { brandId: true } } },
  });

  for (const article of articles) {
    if (!article.imageDataBase64) continue;
    const raw = Buffer.from(article.imageDataBase64, 'base64');
    const { file } = await uploadMediaFile(db, storage, actor, {
      brandId: article.site.brandId,
      bytes: raw,
      source: 'GENERATED',
      provenance: {
        prompt: article.imagePrompt ?? undefined,
        migratedFrom: 'Article.imageDataBase64',
      },
      tags: ['article-hero'],
    });
    const roundTrip = await storage.get(file.storageKey);
    if (!roundTrip || createHash('sha256').update(roundTrip.body).digest('hex') !== file.sha256) {
      throw new Error(`Backfill round-trip verification failed for article ${article.id}.`);
    }
    await db.article.update({ where: { id: article.id }, data: { heroMediaFileId: file.id } });
    heroesMigrated += 1;
  }

  const inlineRows = await db.articleImage.findMany({
    where: {
      article: articleWhere(s),
      mediaFileId: null,
      dataBase64: { not: null },
      mimeType: { not: null },
    },
    include: { article: { select: { site: { select: { brandId: true } } } } },
  });

  for (const img of inlineRows) {
    if (!img.dataBase64) continue;
    const raw = Buffer.from(img.dataBase64, 'base64');
    const { file } = await uploadMediaFile(db, storage, actor, {
      brandId: img.article.site.brandId,
      bytes: raw,
      source: 'GENERATED',
      provenance: { prompt: img.prompt, migratedFrom: 'ArticleImage.dataBase64' },
      tags: ['article-inline'],
      description: img.alt ?? undefined,
    });
    const roundTrip = await storage.get(file.storageKey);
    if (!roundTrip || createHash('sha256').update(roundTrip.body).digest('hex') !== file.sha256) {
      throw new Error(`Backfill round-trip verification failed for inline image ${img.id}.`);
    }
    await db.articleImage.update({ where: { id: img.id }, data: { mediaFileId: file.id } });
    inlineMigrated += 1;
  }

  return { heroesMigrated, inlineMigrated };
}
