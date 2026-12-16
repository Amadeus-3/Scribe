import type { BrandKit, BrandKitSuggestion, BrandKitVersion, Prisma, PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import { assertBrandInScope, type TenantScope } from '../tenancy/scope';
import { deriveBrandPalette } from './palette';
import {
  BrandContextSchema,
  BrandKitSaveInputSchema,
  BrandKitSnapshotSchema,
  BrandKitSuggestionPayloadSchema,
  HandlesSchema,
  LogoSetSchema,
  TemplateDefaultsSchema,
  TypographySchema,
  VisualStyleSchema,
  VoiceSchema,
  defaultBrandKitSnapshot,
  type BrandKitSnapshot,
  type BrandKitSuggestionPayload,
} from './schemas';

export interface BrandKitDTO {
  id: string;
  brandId: string;
  version: number;
  snapshot: BrandKitSnapshot;
  updatedAt: Date;
}

export interface BrandKitSuggestionDTO {
  id: string;
  brandId: string;
  status: string;
  payload: BrandKitSuggestionPayload;
  createdAt: Date;
}

function rowToSnapshot(row: BrandKit): BrandKitSnapshot {
  return BrandKitSnapshotSchema.parse({
    version: row.version,
    palette: row.palette,
    typography: row.typography,
    logos: row.logos,
    voice: row.voice,
    context: row.context,
    visualStyle: row.visualStyle,
    handles: row.handles,
    templateDefaults: row.templateDefaults,
  });
}

function toBrandKitDTO(row: BrandKit): BrandKitDTO {
  return {
    id: row.id,
    brandId: row.brandId,
    version: row.version,
    snapshot: rowToSnapshot(row),
    updatedAt: row.updatedAt,
  };
}

function toSuggestionDTO(row: BrandKitSuggestion): BrandKitSuggestionDTO {
  return {
    id: row.id,
    brandId: row.brandId,
    status: row.status,
    payload: BrandKitSuggestionPayloadSchema.parse(row.payload),
    createdAt: row.createdAt,
  };
}

export async function getBrandKit(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope?: TenantScope,
): Promise<BrandKitDTO | null> {
  authorize(actor, 'brandKit.read', { ...scope, brandId });
  await assertBrandInScope(db, brandId, scope);
  const row = await db.brandKit.findUnique({ where: { brandId } });
  return row ? toBrandKitDTO(row) : null;
}

export async function getOrDefaultBrandKitSnapshot(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope?: TenantScope,
): Promise<BrandKitSnapshot> {
  const kit = await getBrandKit(db, actor, brandId, scope);
  return kit ? kit.snapshot : defaultBrandKitSnapshot();
}

export async function listBrandKitVersions(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope?: TenantScope,
): Promise<Array<{ id: string; version: number; createdById: string | null; createdAt: Date }>> {
  authorize(actor, 'brandKit.read', { ...scope, brandId });
  await assertBrandInScope(db, brandId, scope);
  return db.brandKitVersion.findMany({
    where: { brandId },
    select: { id: true, version: true, createdById: true, createdAt: true },
    orderBy: { version: 'desc' },
  });
}

export async function getBrandKitVersion(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  version: number,
  scope?: TenantScope,
): Promise<{ version: number; snapshot: BrandKitSnapshot; createdAt: Date } | null> {
  authorize(actor, 'brandKit.read', { ...scope, brandId });
  await assertBrandInScope(db, brandId, scope);
  const row: BrandKitVersion | null = await db.brandKitVersion.findUnique({
    where: { brandId_version: { brandId, version } },
  });
  if (!row) return null;
  return {
    version: row.version,
    snapshot: BrandKitSnapshotSchema.parse(row.snapshot),
    createdAt: row.createdAt,
  };
}

export async function saveBrandKit(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  rawInput: unknown,
  scope?: TenantScope,
): Promise<BrandKitDTO> {
  authorize(actor, 'brandKit.update', { ...scope, brandId });
  const input = BrandKitSaveInputSchema.parse(rawInput);

  return db.$transaction(async (tx) => {
    const brand = await assertBrandInScope(tx, brandId, scope);
    authorize(actor, 'brandKit.update', {
      organizationId: brand.organizationId,
      brandId,
    });

    const existing = await tx.brandKit.findUnique({ where: { brandId } });
    const prevSnapshot = existing ? rowToSnapshot(existing) : defaultBrandKitSnapshot();
    const nextVersion = existing ? existing.version + 1 : 1;

    const palette = deriveBrandPalette(input.paletteColors);
    const typography = TypographySchema.parse(input.typography ?? prevSnapshot.typography);
    const logos = LogoSetSchema.parse(input.logos ?? prevSnapshot.logos);
    const voice = VoiceSchema.parse(input.voice ?? prevSnapshot.voice);
    const context = BrandContextSchema.parse(input.context ?? prevSnapshot.context);
    const visualStyle = VisualStyleSchema.parse(input.visualStyle ?? prevSnapshot.visualStyle);
    const handles = HandlesSchema.parse(input.handles ?? prevSnapshot.handles);
    const templateDefaults = TemplateDefaultsSchema.parse(
      input.templateDefaults ?? prevSnapshot.templateDefaults,
    );

    const snapshot = BrandKitSnapshotSchema.parse({
      version: nextVersion,
      palette,
      typography,
      logos,
      voice,
      context,
      visualStyle,
      handles,
      templateDefaults,
    });

    const saved = await tx.brandKit.upsert({
      where: { brandId },
      create: {
        brandId,
        version: nextVersion,
        palette: snapshot.palette as Prisma.InputJsonValue,
        typography: snapshot.typography as Prisma.InputJsonValue,
        logos: snapshot.logos as Prisma.InputJsonValue,
        voice: snapshot.voice as Prisma.InputJsonValue,
        context: snapshot.context as Prisma.InputJsonValue,
        visualStyle: snapshot.visualStyle as Prisma.InputJsonValue,
        handles: snapshot.handles as Prisma.InputJsonValue,
        templateDefaults: snapshot.templateDefaults as Prisma.InputJsonValue,
      },
      update: {
        version: nextVersion,
        palette: snapshot.palette as Prisma.InputJsonValue,
        typography: snapshot.typography as Prisma.InputJsonValue,
        logos: snapshot.logos as Prisma.InputJsonValue,
        voice: snapshot.voice as Prisma.InputJsonValue,
        context: snapshot.context as Prisma.InputJsonValue,
        visualStyle: snapshot.visualStyle as Prisma.InputJsonValue,
        handles: snapshot.handles as Prisma.InputJsonValue,
        templateDefaults: snapshot.templateDefaults as Prisma.InputJsonValue,
      },
    });

    await tx.brandKitVersion.create({
      data: {
        brandId,
        version: nextVersion,
        snapshot: snapshot as Prisma.InputJsonValue,
        createdById: actor.id,
      },
    });

    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'brandKit.updated',
      entityType: 'BrandKit',
      entityId: saved.id,
      organizationId: brand.organizationId,
      brandId,
      metadata: {
        version: nextVersion,
        adjustments: palette.adjustments.length,
      },
    });

    return toBrandKitDTO(saved);
  });
}

export async function createBrandKitSuggestion(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  rawPayload: unknown,
  scope?: TenantScope,
): Promise<BrandKitSuggestionDTO> {
  authorize(actor, 'brandKit.update', { ...scope, brandId });
  const brand = await assertBrandInScope(db, brandId, scope);
  const payload = BrandKitSuggestionPayloadSchema.parse(rawPayload);

  return db.$transaction(async (tx) => {
    const created = await tx.brandKitSuggestion.create({
      data: {
        brandId,
        payload: payload as Prisma.InputJsonValue,
        status: 'pending',
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'brandKit.suggestionCreated',
      entityType: 'BrandKitSuggestion',
      entityId: created.id,
      organizationId: brand.organizationId,
      brandId,
      metadata: { sourceUrl: payload.sourceUrl },
    });
    return toSuggestionDTO(created);
  });
}

export async function listBrandKitSuggestions(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope?: TenantScope,
): Promise<BrandKitSuggestionDTO[]> {
  authorize(actor, 'brandKit.read', { ...scope, brandId });
  await assertBrandInScope(db, brandId, scope);
  const rows = await db.brandKitSuggestion.findMany({
    where: { brandId },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  return rows.map(toSuggestionDTO);
}

/**
 * Human-confirmed application of an extracted BrandKitSuggestion. Never called
 * automatically by background jobs.
 */
export async function applyBrandKitSuggestion(
  db: PrismaClient,
  actor: Actor,
  suggestionId: string,
  options: { useExtractedColors?: boolean } = {},
  scope?: TenantScope,
): Promise<BrandKitDTO> {
  authorize(actor, 'brandKit.update', scope);
  const row = await db.brandKitSuggestion.findUnique({ where: { id: suggestionId } });
  if (!row) {
    throw new Error('Suggestion not found.');
  }
  const brand = await assertBrandInScope(db, row.brandId, scope);
  authorize(actor, 'brandKit.update', {
    organizationId: brand.organizationId,
    brandId: row.brandId,
  });

  const payload = BrandKitSuggestionPayloadSchema.parse(row.payload);
  const current = await getBrandKit(db, actor, row.brandId, scope);
  const base = current?.snapshot ?? defaultBrandKitSnapshot();

  const mergedColors =
    options.useExtractedColors && payload.paletteColors.length > 0
      ? payload.paletteColors.slice(0, 6)
      : base.palette.inputs;

  const nextHeadingFamily = payload.fontFamilies[0] ?? base.typography.heading.family;
  const nextBodyFamily = payload.fontFamilies[1] ?? payload.fontFamilies[0] ?? base.typography.body.family;

  const saved = await saveBrandKit(
    db,
    actor,
    row.brandId,
    {
      paletteColors: mergedColors,
      typography: {
        ...base.typography,
        heading: { ...base.typography.heading, family: nextHeadingFamily },
        body: { ...base.typography.body, family: nextBodyFamily },
      },
      logos: base.logos,
      voice: { ...base.voice, ...payload.voice },
      context: { ...base.context, ...payload.context },
      visualStyle: base.visualStyle,
      handles: { ...base.handles, ...payload.handles },
      templateDefaults: base.templateDefaults,
    },
    scope,
  );

  await db.$transaction(async (tx) => {
    await tx.brandKitSuggestion.update({
      where: { id: suggestionId },
      data: { status: 'applied' },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'brandKit.suggestionApplied',
      entityType: 'BrandKitSuggestion',
      entityId: suggestionId,
      organizationId: brand.organizationId,
      brandId: row.brandId,
      metadata: { brandKitVersion: saved.version },
    });
  });

  return saved;
}

export async function dismissBrandKitSuggestion(
  db: PrismaClient,
  actor: Actor,
  suggestionId: string,
  scope?: TenantScope,
): Promise<void> {
  authorize(actor, 'brandKit.update', scope);
  const row = await db.brandKitSuggestion.findUnique({ where: { id: suggestionId } });
  if (!row) {
    throw new Error('Suggestion not found.');
  }
  const brand = await assertBrandInScope(db, row.brandId, scope);
  await db.$transaction(async (tx) => {
    await tx.brandKitSuggestion.update({
      where: { id: suggestionId },
      data: { status: 'dismissed' },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'brandKit.suggestionDismissed',
      entityType: 'BrandKitSuggestion',
      entityId: suggestionId,
      organizationId: brand.organizationId,
      brandId: row.brandId,
    });
  });
}
