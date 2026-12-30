import type {
  BrandKit,
  BrandKitSuggestion,
  BrandKitVersion,
  Prisma,
  PrismaClient,
} from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import {
  CrossTenantAccessError,
  assertBrandInScope,
  assertMediaFileInScope,
  brandWhere,
  resolveScope,
  type ScopeNarrowing,
  type TenantScope,
} from '../tenancy/scope';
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
  type BrandContext,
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
  scope?: ScopeNarrowing,
): Promise<BrandKitDTO | null> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.read', { ...s, brandId });
  await assertBrandInScope(db, brandId, s);
  const row = await db.brandKit.findUnique({ where: { brandId } });
  return row ? toBrandKitDTO(row) : null;
}

export async function getOrDefaultBrandKitSnapshot(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope?: ScopeNarrowing,
): Promise<BrandKitSnapshot> {
  const kit = await getBrandKit(db, actor, brandId, scope);
  return kit ? kit.snapshot : defaultBrandKitSnapshot();
}

export async function listBrandKitVersions(
  db: PrismaClient,
  actor: Actor,
  brandId: string,
  scope?: ScopeNarrowing,
): Promise<Array<{ id: string; version: number; createdById: string | null; createdAt: Date }>> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.read', { ...s, brandId });
  await assertBrandInScope(db, brandId, s);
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
  scope?: ScopeNarrowing,
): Promise<{ version: number; snapshot: BrandKitSnapshot; createdAt: Date } | null> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.read', { ...s, brandId });
  await assertBrandInScope(db, brandId, s);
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
  scope?: ScopeNarrowing,
): Promise<BrandKitDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.update', { ...s, brandId });
  const input = BrandKitSaveInputSchema.parse(rawInput);

  return db.$transaction(async (tx) => {
    const brand = await assertBrandInScope(tx, brandId, s);
    authorize(actor, 'brandKit.update', {
      organizationId: brand.organizationId,
      brandId,
    });

    // One client's logo must never end up on another client's artwork.
    for (const mediaFileId of Object.values(input.logos ?? {})) {
      if (!mediaFileId) continue;
      await assertMediaFileInScope(tx, mediaFileId, {
        organizationId: brand.organizationId,
        brandId,
      });
    }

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
  scope?: ScopeNarrowing,
): Promise<BrandKitSuggestionDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.update', { ...s, brandId });
  const brand = await assertBrandInScope(db, brandId, s);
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
  scope?: ScopeNarrowing,
): Promise<BrandKitSuggestionDTO[]> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.read', { ...s, brandId });
  await assertBrandInScope(db, brandId, s);
  const rows = await db.brandKitSuggestion.findMany({
    where: { brandId },
    orderBy: { createdAt: 'desc' },
    take: 20,
  });
  return rows.map(toSuggestionDTO);
}

/**
 * A suggestion of a brand inside the scope. One of another organisation is
 * reported exactly like a missing one, so suggestion ids cannot be probed.
 */
export async function findSuggestionInScope(
  db: PrismaClient,
  suggestionId: string,
  scope: TenantScope,
): Promise<BrandKitSuggestion> {
  const row = await db.brandKitSuggestion.findFirst({
    where: { id: suggestionId, brand: brandWhere(scope) },
  });
  if (!row) throw new CrossTenantAccessError('Suggestion not found.');
  return row;
}

/** Only the values that say something, so a gap never replaces what is there. */
function filledIn<T extends object>(values: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(values).filter(
      ([, value]) => value && !(Array.isArray(value) && value.length === 0),
    ),
  ) as Partial<T>;
}

/** The owner's own entries first, then the ones they did not have yet. */
function addNew<T>(own: T[], found: T[] | undefined, nameOf: (entry: T) => string): T[] {
  const known = new Set(own.map((entry) => nameOf(entry).trim().toLowerCase()));
  return [
    ...own,
    ...(found ?? []).filter((entry) => {
      const name = nameOf(entry).trim().toLowerCase();
      if (!name || known.has(name)) return false;
      known.add(name);
      return true;
    }),
  ];
}

/**
 * What a "never say this" line forbids, without the words around it, so that "No
 * get-rich-quick claims" and "No get-rich-quick promises" count as one. Only the
 * opening "no" and the closing noun go: a "not" or a number further in changes
 * the rule, and a rule must never be lost because it resembles another.
 */
function forbiddenClaim(line: string): string {
  const text = line
    .toLowerCase()
    .replace(/["“”„«»]/g, '')
    .replace(/\s+/g, ' ')
    .replace(/[ .,;:!]+$/, '')
    .trim();
  const claim = text
    .replace(/^(?:no|never|avoid|do not|don['’]t) /, '')
    .replace(/ (?:style )?(?:claims?|promises?|statements?)$/, '');
  return claim || text;
}

/**
 * The words of a fact whatever their order, so that "49% average score" and "The
 * average score is 49%" count as one. Every number, place and "no" is kept: a
 * fact must never be lost because it resembles another.
 */
function wordsOfFact(claim: string): string {
  return claim
    .toLowerCase()
    .split(/\s+/)
    .map((word) => word.replace(/^[("'“‘«[]+|[)"'”’»\].,;:!?]+$/g, ''))
    .filter((word) => word && !/^(?:an?|the|is|are)$/.test(word))
    .sort()
    .join(' ');
}

/**
 * Adds what was read from the website to the owner's own facts. What they wrote
 * is never replaced: a claim they restricted has to stay restricted.
 *
 * The model words the same strength differently at every reading, so the lines an
 * earlier reading of the same address brought in make room for the new ones. A
 * line the owner has changed since is theirs and stays.
 */
function mergeContext(
  own: BrandContext,
  found: BrandKitSuggestionPayload['context'],
  earlier: Array<BrandKitSuggestionPayload['context']>,
): BrandContext {
  const self = (entry: string) => entry;
  const readBefore = new Set(earlier.flatMap((context) => context.differentiators ?? []));
  const ownDifferentiators = found.differentiators?.length
    ? own.differentiators.filter((line) => !readBefore.has(line))
    : own.differentiators;
  return {
    ...own,
    summary: found.summary?.trim() || own.summary,
    offerings: addNew(own.offerings, found.offerings, (entry) => entry.name),
    differentiators: addNew(ownDifferentiators, found.differentiators, self),
    proofPoints: addNew([], [...own.proofPoints, ...(found.proofPoints ?? [])], (entry) =>
      wordsOfFact(entry.claim),
    ),
    restrictedClaims: addNew(
      [],
      [...own.restrictedClaims, ...(found.restrictedClaims ?? [])],
      forbiddenClaim,
    ),
    terminology: {
      preferred: addNew(own.terminology.preferred, found.terminology?.preferred, self),
      productNames: addNew(own.terminology.productNames, found.terminology?.productNames, self),
      avoid: addNew(own.terminology.avoid, found.terminology?.avoid, self),
    },
  };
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
  scope?: ScopeNarrowing,
): Promise<BrandKitDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.update', s);
  const row = await findSuggestionInScope(db, suggestionId, s);
  const brand = await assertBrandInScope(db, row.brandId, s);
  authorize(actor, 'brandKit.update', {
    organizationId: brand.organizationId,
    brandId: row.brandId,
  });

  const payload = BrandKitSuggestionPayloadSchema.parse(row.payload);
  const current = await getBrandKit(db, actor, row.brandId, s);
  const base = current?.snapshot ?? defaultBrandKitSnapshot();
  const usedBefore = await db.brandKitSuggestion.findMany({
    where: { brandId: row.brandId, status: 'applied' },
    select: { payload: true },
  });
  const earlier = usedBefore.flatMap((used) => {
    const read = BrandKitSuggestionPayloadSchema.safeParse(used.payload);
    return read.success && read.data.sourceUrl === payload.sourceUrl ? [read.data.context] : [];
  });

  const mergedColors =
    options.useExtractedColors && payload.paletteColors.length > 0
      ? payload.paletteColors.slice(0, 6)
      : base.palette.inputs;

  const nextHeadingFamily = payload.fontFamilies[0] ?? base.typography.heading.family;
  const nextBodyFamily =
    payload.fontFamilies[1] ?? payload.fontFamilies[0] ?? base.typography.body.family;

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
      voice: { ...base.voice, ...filledIn(payload.voice) },
      context: mergeContext(base.context, payload.context, earlier),
      visualStyle: base.visualStyle,
      handles: { ...base.handles, ...filledIn(payload.handles) },
      templateDefaults: base.templateDefaults,
    },
    s,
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
  scope?: ScopeNarrowing,
): Promise<void> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'brandKit.update', s);
  const row = await findSuggestionInScope(db, suggestionId, s);
  const brand = await assertBrandInScope(db, row.brandId, s);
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
