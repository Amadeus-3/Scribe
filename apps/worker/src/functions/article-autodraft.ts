import { NonRetriableError } from 'inngest';
import {
  prisma,
  getSettings,
  logger,
  systemActorFor,
  autoAssignArticleTaxonomy,
  generateArticleDraft,
  generateArticleImage,
  generateArticleInlineImage,
  getOpenRouterApiKeyForImages,
  getOpenRouterApiKey,
  holdKeywordClaim,
  recordKeywordSkipped,
  releaseKeyword,
  resumeAutopilot,
  settleFailedDraft,
  suggestArticleInlineImages,
  KeywordClaimedDataSchema,
  PIPELINE_EVENTS,
  UNEXPECTED_DRAFT_FAILURE_MESSAGE,
  type Actor,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { eventTenant, eventTenantForFailure } from './tenant';

/**
 * Draft one claimed keyword into a complete, review-ready article.
 *
 * One Inngest run per article, rather than a loop inside the tick, because:
 * the tick is cheap and 15-minutely while this is minutes of paid LLM calls;
 * they need opposite retry policies; per-site concurrency and per-keyword
 * idempotency are inexpressible in a loop; and an individually inspectable,
 * retryable run per article is what makes the autopilot watchable.
 *
 * Enrichment stays INLINE as steps here rather than fanning out further. The
 * extras are short, share the article context, and run after the draft
 * transaction has committed — so "the article reached PENDING_REVIEW" is a
 * structural guarantee rather than a convention.
 */
/** Inngest types concurrency as a fixed tuple, so annotate rather than widen. */
const AUTODRAFT_CONCURRENCY: [{ key: string; limit: number }, { limit: number }] = [
  // Serialize per site so two drafts never race on the same budget or CMS.
  { key: 'event.data.siteId', limit: 1 },
  // Global cap: bounds worst-case budget overshoot to one in-flight call.
  { limit: 1 },
];

export const ARTICLE_AUTODRAFT_CONFIG = {
  id: 'article-autodraft',
  name: 'Autopilot: draft and enrich an article',
  retries: 2,
  // A duplicated claim event starts exactly one run. The claim time is part of
  // the key because Inngest remembers it for 24 hours: with the keyword alone, a
  // person retrying a failed article that day would be ignored without a word.
  // Claims are atomic, so two claims of one keyword are never concurrent.
  idempotency: 'event.data.keywordId + "-" + event.data.claimedAt',
  concurrency: AUTODRAFT_CONCURRENCY,
} as const;

/** Long drafts take minutes. Node gives up on an answer that has not begun at 300 s. */
const DRAFT_TIMEOUT_MS = 280_000;

type EnrichmentOutcome = 'ok' | 'skipped' | 'failed';

/** A stored key that cannot be read is treated as missing: saving it again fixes both. */
async function readApiKey(actor: Actor): Promise<string | undefined> {
  try {
    return await getOpenRouterApiKey(prisma, actor);
  } catch (error) {
    logger.error(
      {
        organizationId: actor.organizationId,
        error: error instanceof Error ? error.name : 'unknown',
      },
      'stored OpenRouter key could not be read',
    );
    return undefined;
  }
}

export const articleAutodraft = inngest.createFunction(
  {
    ...ARTICLE_AUTODRAFT_CONFIG,
    onFailure: async ({ event }) => {
      // Failures of the writing itself are settled inside the draft step (see
      // settleFailedDraft). What reaches this handler is a bug or a crash, and
      // it releases to SKIPPED, never QUEUED: QUEUED would let the next tick
      // re-claim an undraftable keyword and loop forever, 96 times a day.
      const inner = KeywordClaimedDataSchema.safeParse(event.data.event?.data);
      if (!inner.success) return;
      // Act only in the keyword's own organisation, and not at all for a
      // payload whose site is not the keyword's.
      const tenant = await eventTenantForFailure(
        prisma,
        { kind: 'keyword', id: inner.data.keywordId },
        { siteId: inner.data.siteId },
      );
      if (!tenant) return;
      logger.error(
        { keywordId: inner.data.keywordId, error: event.data.error?.message },
        'article run failed',
      );
      await prisma.$transaction(async (tx) => {
        const { keywordId } = inner.data;
        // Nothing to release means the article was written before the failure.
        if (!(await releaseKeyword(tx, keywordId, 'SKIPPED', tenant.organizationId))) return;
        await recordKeywordSkipped(
          tx,
          systemActorFor(tenant.organizationId),
          keywordId,
          UNEXPECTED_DRAFT_FAILURE_MESSAGE,
        );
      });
    },
  },
  { event: PIPELINE_EVENTS.keywordClaimed },
  async ({ event, step, attempt }) => {
    const data = KeywordClaimedDataSchema.parse(event.data);
    // The organisation is the keyword's, read from the database. Acting as its
    // system actor makes the API keys, settings and budget below that
    // organisation's.
    const tenant = await step.run('resolve-tenant', async () => {
      const found = await eventTenant(
        prisma,
        { kind: 'keyword', id: data.keywordId },
        { siteId: data.siteId },
      );
      if (!found) throw new NonRetriableError('Keyword not found.');
      return found;
    });
    const actor = systemActorFor(tenant.organizationId);
    const settings = await step.run('load-settings', () =>
      getSettings(prisma, tenant.organizationId),
    );

    // FATAL: without a draft there is nothing to review.
    const drafted = await step.run('draft', async () => {
      if (!(await holdKeywordClaim(prisma, data.keywordId, tenant.organizationId))) {
        return { stopped: 'This keyword no longer needs an article.' };
      }
      try {
        const article = await generateArticleDraft(
          prisma,
          actor,
          {
            siteId: data.siteId,
            keyword: data.term,
            keywordId: data.keywordId,
            instructions: data.instructions,
          },
          { apiKey: await readApiKey(actor), timeoutMs: DRAFT_TIMEOUT_MS },
        );
        // Never return the DTO: it carries imageDataBase64, which would persist
        // multi-megabyte blobs into Inngest step state on every attempt.
        return {
          articleId: article.id,
          title: article.title,
          wordCount: article.wordCount,
          seoScore: article.seoReport?.score ?? null,
          hasTaxonomy: article.categorySlug !== null || article.tagSlugs.length > 0,
        };
      } catch (error) {
        logger.warn(
          {
            keywordId: data.keywordId,
            attempt,
            error: error instanceof Error ? error.message : 'unknown',
          },
          'article draft failed',
        );
        const outcome = await settleFailedDraft(prisma, actor, {
          keywordId: data.keywordId,
          error,
          attempt,
        });
        if (outcome.retry) throw error;
        return { stopped: outcome.reason };
      }
    });
    if ('stopped' in drafted) return drafted;

    // Whatever autopilot was waiting for, writing works again.
    await step.run('resume-autopilot', () => resumeAutopilot(prisma, actor));

    const articleId = drafted.articleId;
    let taxonomy: EnrichmentOutcome = 'skipped';
    let heroImage: EnrichmentOutcome = 'skipped';
    let inlineOk = 0;
    let inlineFailed = 0;

    /**
     * Everything below is best-effort by design. The article has already
     * reached PENDING_REVIEW, every extra has a one-click dashboard button for
     * the reviewer to fill any gap, and each call re-checks the per-article
     * budget ceiling. A missing image is visible and recoverable; losing the
     * article would not be.
     */
    const bestEffort = async (
      name: string,
      run: () => Promise<void>,
    ): Promise<EnrichmentOutcome> => {
      try {
        await run();
        return 'ok';
      } catch (e) {
        logger.warn(
          { articleId, step: name, error: e instanceof Error ? e.message : 'unknown' },
          'autopilot enrichment step failed; article still reaches review',
        );
        return 'failed';
      }
    };

    // The writer is offered the same lists, so ask again only when it chose nothing.
    if (settings.autopilot_assign_taxonomy && !drafted.hasTaxonomy) {
      taxonomy = await step.run('taxonomy', () =>
        bestEffort('taxonomy', async () => {
          await autoAssignArticleTaxonomy(prisma, actor, articleId, {
            apiKey: await readApiKey(actor),
          });
        }),
      );
    }

    if (settings.autopilot_generate_hero_image) {
      heroImage = await step.run('hero-image', () =>
        bestEffort('hero-image', async () => {
          const apiKey = await getOpenRouterApiKeyForImages(prisma, actor).catch(() => undefined);
          await generateArticleImage(prisma, actor, articleId, {
            apiKey: apiKey ?? undefined,
          });
        }),
      );
    }

    if (settings.autopilot_generate_inline_images) {
      await step.run('suggest-inline-images', () =>
        bestEffort('suggest-inline-images', async () => {
          const existing = await prisma.articleImage.count({ where: { articleId } });
          if (existing > 0) return;
          await suggestArticleInlineImages(prisma, actor, articleId, {
            apiKey: await readApiKey(actor),
          });
        }),
      );

      // Freeze the list in its own step. Re-reading the DB on each attempt
      // would shift the step ids below between attempts and diverge Inngest's
      // memoization.
      const pending = await step.run('list-inline-images', async () => {
        const images = await prisma.articleImage.findMany({
          where: { articleId, dataBase64: null },
          orderBy: { position: 'asc' },
          select: { id: true },
          take: settings.autopilot_max_inline_images,
        });
        return images.map((image) => image.id);
      });

      for (const imageId of pending) {
        const outcome = await step.run(`inline-image-${imageId}`, () =>
          bestEffort(`inline-image-${imageId}`, async () => {
            const apiKey = await getOpenRouterApiKeyForImages(prisma, actor).catch(() => undefined);
            await generateArticleInlineImage(prisma, actor, imageId, {
              apiKey: apiKey ?? undefined,
            });
          }),
        );
        if (outcome === 'ok') inlineOk += 1;
        else inlineFailed += 1;
      }
    }

    await step.sendEvent('emit-drafted', {
      name: PIPELINE_EVENTS.articleDrafted,
      data: {
        siteId: data.siteId,
        articleId,
        keywordId: data.keywordId,
        title: drafted.title,
        wordCount: drafted.wordCount,
        seoScore: drafted.seoScore,
        enrichment: {
          heroImage,
          inlineImages: { ok: inlineOk, failed: inlineFailed },
          taxonomy,
        },
      },
    });

    return {
      articleId,
      title: drafted.title,
      seoScore: drafted.seoScore,
      enrichment: { taxonomy, heroImage, inlineImages: { ok: inlineOk, failed: inlineFailed } },
    };
  },
);
