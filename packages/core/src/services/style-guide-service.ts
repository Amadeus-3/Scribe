import type { Prisma, PrismaClient, StyleGuide } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { recordAudit } from '../audit/audit-log';
import { StyleGuideInputSchema } from '../domain/style-guide';
import { assertSiteInScope, type TenantScope } from '../tenancy/scope';

export async function getStyleGuide(
  db: PrismaClient,
  actor: Actor,
  siteId: string,
  scope?: TenantScope,
): Promise<StyleGuide | null> {
  authorize(actor, 'styleGuide.read', scope);
  if (scope) {
    await assertSiteInScope(db, siteId, scope);
  }
  return db.styleGuide.findUnique({ where: { siteId } });
}

export async function upsertStyleGuide(
  db: PrismaClient,
  actor: Actor,
  siteId: string,
  input: unknown,
  scope?: TenantScope,
): Promise<StyleGuide> {
  authorize(actor, 'styleGuide.update', scope);
  const data = StyleGuideInputSchema.parse(input);
  const fields = {
    systemPrompt: data.systemPrompt,
    businessContext: data.businessContext ?? null,
    audienceNotes: data.audienceNotes ?? null,
    seoGuidance: data.seoGuidance ?? null,
    imagePromptInstructions: data.imagePromptInstructions ?? null,
    toneNotes: data.toneNotes ?? null,
    formattingRules: data.formattingRules ?? null,
    requiredDisclaimer: data.requiredDisclaimer || null,
    readingLevel: data.readingLevel ?? null,
    bannedPhrases: data.bannedPhrases as Prisma.InputJsonValue,
    topicPillars: data.topicPillars as Prisma.InputJsonValue,
    topicClusters: data.topicClusters as Prisma.InputJsonValue,
    excludedTopics: data.excludedTopics as Prisma.InputJsonValue,
    geo: data.geo ?? null,
  };
  return db.$transaction(async (tx) => {
    const scoped = scope ? await assertSiteInScope(tx, siteId, scope) : null;
    if (scoped) {
      authorize(actor, 'styleGuide.update', {
        organizationId: scoped.organizationId,
        brandId: scoped.brandId,
      });
    }
    const guide = await tx.styleGuide.upsert({
      where: { siteId },
      create: { siteId, ...fields },
      update: fields,
    });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'styleGuide.upserted',
      entityType: 'StyleGuide',
      entityId: guide.id,
      ...(scoped ? { organizationId: scoped.organizationId, brandId: scoped.brandId } : {}),
      metadata: { siteId },
    });
    return guide;
  });
}
