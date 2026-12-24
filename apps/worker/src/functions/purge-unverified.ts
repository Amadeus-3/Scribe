import { prisma, logger, purgeUnverifiedAccounts } from '@scribe/core';
import { inngest } from '../inngest/client';

/**
 * Delete sign-ups nobody confirmed, with their empty workspaces.
 *
 * Open sign-up lets anyone claim an address and a workspace name; an
 * unconfirmed account cannot sign in, so keeping it only blocks the real owner
 * of the address and clutters the database. Platform-level maintenance: it
 * acts for no tenant, and core re-checks each row inside its own transaction
 * so a confirmation landing mid-run is never deleted.
 *
 * Logs only the count: the rows are people who may never have agreed to be
 * here, so their addresses stay out of the logs.
 */
export const PURGE_UNVERIFIED_CONFIG = {
  id: 'purge-unverified-accounts',
  name: 'Purge unconfirmed sign-ups',
  retries: 1,
  concurrency: { limit: 1 },
} as const;

export const purgeUnverified = inngest.createFunction(
  PURGE_UNVERIFIED_CONFIG,
  { cron: '0 3 * * *' },
  async ({ step }) => {
    const purged = await step.run('purge', () => purgeUnverifiedAccounts(prisma));
    logger.info({ purged }, 'unconfirmed sign-ups purged');
    return { purged };
  },
);
