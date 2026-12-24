import { logger, prisma, recoverStuckPublishes } from '@scribe/core';
import { inngest } from '../inngest/client';

/**
 * Finds publishes that died with their worker and marks them as failed, so a
 * person can try again. It never publishes.
 *
 * Its own cron rather than part of pipeline-tick, which skips organisations
 * without autopilot: a person's publish can get stuck in any of them.
 * `retries: 0` because the next run is the retry.
 */
export const PUBLISH_RECOVERY_CONFIG = {
  id: 'publish-recovery',
  name: 'Recover stuck publishes',
  retries: 0,
  concurrency: { limit: 1 },
} as const;

export const publishRecovery = inngest.createFunction(
  PUBLISH_RECOVERY_CONFIG,
  { cron: '*/5 * * * *' },
  async ({ step }) =>
    step.run('recover', async () => {
      const articleIds = await recoverStuckPublishes(prisma);
      if (articleIds.length > 0) {
        logger.warn({ articleIds }, 'stuck publishes marked as failed');
      }
      return { recovered: articleIds.length };
    }),
);
