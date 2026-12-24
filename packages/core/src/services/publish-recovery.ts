import type { PrismaClient } from '@prisma/client';
import { systemActorFor } from '../auth/system-actor';
import { PUBLISH_ATTEMPT_LIMIT_MS } from '../cms/strapi-publisher';
import { transitionArticle } from '../domain/article-transitions';
import { logger } from '../observability/logger';

const STOPPED_MESSAGE =
  'Publishing stopped before it finished, for example because the server restarted. Try again.';

/**
 * Free the articles a dead worker left in PUBLISHING, and return their ids.
 *
 * Nothing else can: while an article is PUBLISHING it can be neither edited nor
 * sent. This only records the failure. It never publishes, and cannot: that
 * needs a grant which only a verified human gets (Spec §10.1.1).
 */
export async function recoverStuckPublishes(
  db: PrismaClient,
  now: Date = new Date(),
): Promise<string[]> {
  const cutoff = new Date(now.getTime() - PUBLISH_ATTEMPT_LIMIT_MS);
  const stuck = await db.article.findMany({
    where: { status: 'PUBLISHING', updatedAt: { lt: cutoff } },
    select: {
      id: true,
      status: true,
      site: { select: { brandId: true, brand: { select: { organizationId: true } } } },
    },
  });

  const recovered: string[] = [];
  for (const article of stuck) {
    const { brandId, brand } = article.site;
    try {
      await db.$transaction(async (tx) => {
        // First, because it fails if the attempt finished after all, and then
        // its publish record must stay as it is.
        await transitionArticle(
          tx,
          article,
          'PUBLISH_FAILED',
          systemActorFor(brand.organizationId),
          {
            action: 'article.publishFailed',
            organizationId: brand.organizationId,
            brandId,
            metadata: { error: STOPPED_MESSAGE },
          },
        );
        await tx.publishRecord.updateMany({
          where: { articleId: article.id, status: 'pending' },
          data: { status: 'failed', error: STOPPED_MESSAGE },
        });
      });
      recovered.push(article.id);
    } catch (e) {
      // One article must not keep the others stuck; the next run tries again.
      logger.warn(
        { articleId: article.id, error: e instanceof Error ? e.message : 'unknown' },
        'could not recover a stuck publish',
      );
    }
  }
  return recovered;
}
