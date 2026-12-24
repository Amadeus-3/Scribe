import { NonRetriableError } from 'inngest';
import {
  draftFailure,
  failArticleRegeneration,
  getArticleRegeneration,
  logger,
  PIPELINE_EVENTS,
  prisma,
  regenerateArticleDraft,
  RegenerateRequestedDataSchema,
  systemActorFor,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { readApiKey } from './api-key';
import { DRAFT_TIMEOUT_MS } from './article-autodraft';
import { eventTenant, eventTenantForFailure } from './tenant';

export const ARTICLE_REGENERATE_CONFIG = {
  id: 'article-regenerate',
  name: 'Rewrite an article',
  retries: 2,
  // As with drafts, one paid call at a time bounds how far a budget can be passed.
  concurrency: { limit: 1 },
} as const;

const UNEXPECTED_MESSAGE = 'Something went wrong while rewriting this article. Try again.';

/**
 * Rewrite one article because a person asked for it (requestArticleRegeneration
 * checked who). The result goes back to review; nothing here can publish.
 */
export const articleRegenerate = inngest.createFunction(
  {
    ...ARTICLE_REGENERATE_CONFIG,
    // A failure that was settled below has its reason recorded already, and this
    // then changes nothing. It is here for crashes.
    onFailure: async ({ event }) => {
      const inner = RegenerateRequestedDataSchema.safeParse(event.data.event?.data);
      if (!inner.success) return;
      const { articleId } = inner.data;
      const tenant = await eventTenantForFailure(prisma, { kind: 'article', id: articleId });
      if (!tenant) return;
      const actor = systemActorFor(tenant.organizationId);
      await failArticleRegeneration(prisma, actor, articleId, UNEXPECTED_MESSAGE);
    },
  },
  { event: PIPELINE_EVENTS.regenerateRequested },
  async ({ event, step, attempt }) => {
    const { articleId, comments } = RegenerateRequestedDataSchema.parse(event.data);
    return step.run('regenerate', async () => {
      const tenant = await eventTenant(prisma, { kind: 'article', id: articleId });
      if (!tenant) return { articleId, stopped: 'This article was removed.' };
      const actor = systemActorFor(tenant.organizationId);
      // Nobody waits for it any more, or it was done and only the answer got lost.
      const { state } = await getArticleRegeneration(prisma, actor, articleId);
      if (state !== 'running') return { articleId, stopped: 'No rewrite is waiting.' };

      try {
        const article = await regenerateArticleDraft(
          prisma,
          actor,
          articleId,
          { comments },
          { apiKey: await readApiKey(actor), timeoutMs: DRAFT_TIMEOUT_MS },
        );
        return { articleId, version: article.currentVersion };
      } catch (error) {
        logger.warn(
          { articleId, attempt, error: error instanceof Error ? error.message : 'unknown' },
          'article rewrite failed',
        );
        const { retries, message } = draftFailure(error);
        if (attempt < retries) throw error;
        const reason = message ?? UNEXPECTED_MESSAGE;
        await failArticleRegeneration(prisma, actor, articleId, reason);
        throw new NonRetriableError(reason, { cause: error });
      }
    });
  },
);
