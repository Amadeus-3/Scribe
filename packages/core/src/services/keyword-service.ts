import type { Keyword, Prisma, PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { recordAudit } from '../audit/audit-log';
import { auditActorFields } from '../auth/system-actor';
import {
  KeywordImportInputSchema,
  KeywordSeedInputSchema,
  KeywordUpdateInputSchema,
} from '../domain/keyword';
import {
  assertKeywordInScope,
  assertSiteInScope,
  resolveScope,
  type ScopeNarrowing,
} from '../tenancy/scope';

export async function listKeywords(
  db: PrismaClient,
  actor: Actor,
  siteId: string,
  scope?: ScopeNarrowing,
): Promise<Keyword[]> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'keyword.read', s);
  await assertSiteInScope(db, siteId, s);
  return db.keyword.findMany({ where: { siteId }, orderBy: { sourcedAt: 'desc' } });
}

/** Add a seed list; returns the number actually created (duplicates skipped). */
export async function addKeywords(
  db: PrismaClient,
  actor: Actor,
  input: unknown,
  scope?: ScopeNarrowing,
): Promise<number> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'keyword.create', s);
  const { siteId, terms } = KeywordSeedInputSchema.parse(input);
  return db.$transaction(async (tx) => {
    const scoped = await assertSiteInScope(tx, siteId, s);
    authorize(actor, 'keyword.create', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    const result = await tx.keyword.createMany({
      data: terms.map((term) => ({ siteId, term })),
      skipDuplicates: true,
    });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'keywords.added',
      entityType: 'Site',
      entityId: siteId,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: { requested: terms.length, created: result.count },
    });
    return result.count;
  });
}

export async function deleteKeyword(
  db: PrismaClient,
  actor: Actor,
  id: string,
  scope?: ScopeNarrowing,
): Promise<void> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'keyword.delete', s);
  await db.$transaction(async (tx) => {
    const scoped = await assertKeywordInScope(tx, id, s);
    authorize(actor, 'keyword.delete', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    const keyword = await tx.keyword.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'keyword.deleted',
      entityType: 'Keyword',
      entityId: id,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: { term: keyword.term, siteId: keyword.siteId },
    });
  });
}

/**
 * Queue keywords with optional research metadata (intent, priority, volume,
 * difficulty). Duplicates within the input (case-insensitive) and terms already
 * queued for the site are skipped. Returns the number created.
 */
export async function importKeywords(
  db: PrismaClient,
  actor: Actor,
  input: unknown,
  scope?: ScopeNarrowing,
): Promise<number> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'keyword.create', s);
  const { siteId, keywords } = KeywordImportInputSchema.parse(input);
  const seen = new Set<string>();
  const unique = keywords.filter((keyword) => {
    const key = keyword.term.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });

  return db.$transaction(async (tx) => {
    const scoped = await assertSiteInScope(tx, siteId, s);
    authorize(actor, 'keyword.create', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    const site = await tx.site.findUnique({ where: { id: siteId }, select: { id: true } });
    if (!site) throw new Error('Site not found.');
    const result = await tx.keyword.createMany({
      data: unique.map((keyword) => ({ siteId, ...keyword })),
      skipDuplicates: true,
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'keywords.added',
      entityType: 'Site',
      entityId: siteId,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: { requested: keywords.length, created: result.count, withMetadata: true },
    });
    return result.count;
  });
}

/**
 * Update a keyword's research metadata, skip it, re-queue it, or release a
 * stale IN_PROGRESS claim (status QUEUED). Keywords that already have an
 * article, or are DONE, keep the status the pipeline gave them.
 */
export async function updateKeyword(
  db: PrismaClient,
  actor: Actor,
  id: string,
  rawInput: unknown,
  scope?: ScopeNarrowing,
): Promise<Keyword> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'keyword.update', s);

  return db.$transaction(async (tx) => {
    const scoped = await assertKeywordInScope(tx, id, s);
    authorize(actor, 'keyword.update', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    // After the scope check: a foreign id gets the 404 whatever the input.
    const input = KeywordUpdateInputSchema.parse(rawInput);
    const current = await tx.keyword.findUnique({
      where: { id },
      include: { article: { select: { id: true } } },
    });
    if (!current) throw new Error('Keyword not found.');
    if (input.status && input.status !== current.status) {
      if (current.article) {
        throw new Error(
          `Keyword already has an article (${current.article.id}); its status is managed by the pipeline.`,
        );
      }
      if (current.status === 'DONE') {
        throw new Error(
          'DONE keywords are managed by the pipeline and cannot be re-queued or skipped.',
        );
      }
    }

    const updated = await tx.keyword.update({
      where: { id },
      data: {
        ...(input.status ? { status: input.status, claimedAt: null } : {}),
        ...(input.intent !== undefined ? { intent: input.intent } : {}),
        ...(input.priority !== undefined ? { priority: input.priority } : {}),
        ...(input.searchVolume !== undefined ? { searchVolume: input.searchVolume } : {}),
        ...(input.difficulty !== undefined ? { difficulty: input.difficulty } : {}),
      },
    });
    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'keyword.updated',
      entityType: 'Keyword',
      entityId: id,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: {
        siteId: current.siteId,
        term: current.term,
        previousStatus: current.status,
        changes: JSON.parse(JSON.stringify(input)) as Prisma.InputJsonValue,
      },
    });
    return updated;
  });
}
