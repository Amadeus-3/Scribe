import {
  prisma,
  getEnv,
  getSettings,
  logger,
  buildReviewDigest,
  listOrganizationsAwaitingReview,
  listUnnotifiedForReview,
  markReviewNotified,
  resolveDigestRecipients,
  sendEmail,
} from '@scribe/core';
import { inngest } from '../inngest/client';

/**
 * Tell each organisation's reviewers what is waiting for them.
 *
 * Runs hourly and checks each organisation's configured hour itself, rather
 * than encoding the hour in the cron, so the send time stays editable from the
 * dashboard like every other autopilot setting.
 *
 * Every organisation gets its own digest: its own articles, its own ADMIN/EDITOR
 * recipients (or its configured list), sent with its own email config. A digest
 * never names another organisation's work.
 */
export const REVIEW_DIGEST_CONFIG = {
  id: 'review-digest',
  name: 'Review digest email',
  retries: 1,
  concurrency: { limit: 1 },
} as const;

export const reviewDigest = inngest.createFunction(
  REVIEW_DIGEST_CONFIG,
  { cron: '0 * * * *' },
  async ({ step }) => {
    const organizationIds = await step.run('list-organizations', () =>
      listOrganizationsAwaitingReview(prisma),
    );

    const results: Array<Record<string, unknown>> = [];
    for (const organizationId of organizationIds) {
      try {
        // Reads only, so one step; the hour is checked inside it so a replay
        // straddling the top of the hour cannot change its mind.
        const prepared = await step.run(`prepare-${organizationId}`, async () => {
          const settings = await getSettings(prisma, organizationId);
          if (!settings.review_digest_enabled) {
            return { skipped: 'review_digest_enabled is false' } as const;
          }
          if (new Date().getUTCHours() !== settings.review_digest_hour_utc) {
            return { skipped: 'outside the configured digest hour' } as const;
          }
          const articles = await listUnnotifiedForReview(prisma, organizationId);
          const digest = buildReviewDigest({
            articles,
            appBaseUrl: getEnv().APP_BASE_URL,
            minArticles: settings.review_digest_min_articles,
          });
          if (!digest) {
            return { skipped: 'nothing to report', pending: articles.length } as const;
          }
          const recipients = await resolveDigestRecipients(
            prisma,
            organizationId,
            settings.review_digest_recipients,
          );
          return {
            skipped: null,
            digest,
            recipients,
            articleIds: articles.map((article) => article.id),
          } as const;
        });
        if (prepared.skipped !== null) {
          results.push({ organizationId, ...prepared });
          continue;
        }
        if (prepared.recipients.length === 0) {
          results.push({ organizationId, skipped: 'no recipients' });
          continue;
        }

        const sent = await step.run(`send-${organizationId}`, () =>
          sendEmail(prisma, organizationId, { to: prepared.recipients, ...prepared.digest }),
        );
        if (!sent) {
          results.push({ organizationId, skipped: 'email not configured' });
          continue;
        }

        // Marked AFTER a successful send, deliberately. This gives at-least-once
        // delivery: a send that succeeds and a mark that fails produces a
        // duplicate email, which is the right failure direction for a
        // notification. Marking first would risk silently never telling anyone.
        const marked = await step.run(`mark-notified-${organizationId}`, () =>
          markReviewNotified(prisma, organizationId, prepared.articleIds),
        );

        logger.info(
          { organizationId, recipients: prepared.recipients.length, articles: marked },
          'review digest sent',
        );
        results.push({
          organizationId,
          sent: true,
          recipients: prepared.recipients.length,
          articles: marked,
        });
      } catch (e) {
        // Isolated: one organisation's mail failure must not silence the others.
        logger.warn(
          { organizationId, error: e instanceof Error ? e.message : 'unknown' },
          'review digest failed for an organisation',
        );
        results.push({ organizationId, failed: true });
      }
    }

    return { organizations: results };
  },
);
