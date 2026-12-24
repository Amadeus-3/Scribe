import {
  prisma,
  logger,
  claimNextKeyword,
  listAutopilotOrganizations,
  planAutopilotTick,
  reclaimStaleKeywords,
  ABANDONED_CLAIM_MINUTES,
  PIPELINE_EVENTS,
  TickRequestedDataSchema,
} from '@scribe/core';
import { inngest } from '../inngest/client';

/**
 * The autopilot heartbeat.
 *
 * The cron is FIXED because Inngest cron strings are static in the function
 * definition and only take effect on re-registration. Every policy question —
 * how many articles a week, how far apart, within which hours, how big a review
 * backlog to tolerate — is answered from each organisation's Settings on each
 * run, so the dashboard controls behaviour without a deploy or a restart.
 *
 * One run loops over the organisations that have an eligible site. Each is
 * planned with its own settings, sites and budget (`planAutopilotTick`), so one
 * organisation over budget or failing pauses only itself.
 *
 * The function itself stays deliberately thin: the planning lives in
 * packages/core (pipeline-service and the pure `decidePacing`), which is where
 * the tests are.
 *
 * `retries: 0` is correct here — the next tick in 15 minutes IS the retry, and
 * a retried tick would re-read state that has already moved on.
 */
export const PIPELINE_TICK_CONFIG = {
  id: 'pipeline-tick',
  name: 'Autopilot tick',
  retries: 0,
  concurrency: { limit: 1 },
} as const;

interface SiteResult {
  siteId: string;
  name: string;
  reason: string;
  claimed?: string;
}

export const pipelineTick = inngest.createFunction(
  PIPELINE_TICK_CONFIG,
  [{ cron: '*/15 * * * *' }, { event: PIPELINE_EVENTS.tickRequested }],
  async ({ event, step, runId }) => {
    // Event payloads are external input even when we emitted them (§10.1.5).
    const requested =
      event?.name === PIPELINE_EVENTS.tickRequested
        ? TickRequestedDataSchema.parse(event.data)
        : null;

    // People start articles by hand with autopilot off, and those claims can be
    // orphaned too, so the cron cleans up for everyone before pacing anyone.
    if (!requested) {
      await step.run('release-abandoned-claims', () =>
        reclaimStaleKeywords(prisma, ABANDONED_CLAIM_MINUTES),
      );
    }

    // A manual request only narrows the run, to the organisation of the site
    // or user it names, both read from the database.
    const organizationIds = await step.run('list-organizations', () =>
      listAutopilotOrganizations(
        prisma,
        requested ? { siteId: requested.siteId, actorId: requested.actorId } : null,
      ),
    );
    if (organizationIds.length === 0) {
      return { skipped: 'no eligible sites' };
    }

    const organizations: Array<Record<string, unknown>> = [];
    for (const organizationId of organizationIds) {
      try {
        const plan = await step.run(`plan-${organizationId}`, () =>
          planAutopilotTick(prisma, organizationId, { siteId: requested?.siteId }),
        );
        if (plan.skipped) {
          if (plan.skipped === 'budget_reserve_reached') {
            logger.warn(
              { organizationId, ...plan.budget },
              'autopilot paused: monthly budget reserve reached',
            );
          } else if (plan.skipped === 'no_api_key' || plan.reason) {
            logger.warn(
              { organizationId, skipped: plan.skipped, reason: plan.reason },
              'autopilot is waiting for a person',
            );
          }
          organizations.push({
            organizationId,
            skipped: plan.skipped,
            ...(plan.reason ? { reason: plan.reason } : {}),
            reclaimed: plan.reclaimed,
            ...(plan.budget ?? {}),
          });
          continue;
        }

        const results: SiteResult[] = [];
        for (const site of plan.sites) {
          // Top the queue up on demand. discovery-run is rate-limited per site,
          // so this cannot pay for discovery twice in a day however often it fires.
          if (site.requestDiscovery) {
            await step.sendEvent(`request-discovery-${site.siteId}`, {
              name: PIPELINE_EVENTS.discoveryRequested,
              data: { siteId: site.siteId, reason: 'buffer_low' as const },
            });
          }

          if (site.slots === 0) {
            results.push({ siteId: site.siteId, name: site.name, reason: site.reason });
            continue;
          }

          // One claim per site per tick. The cap is structural, not incidental:
          // it bounds worst-case budget overshoot to a single article.
          const claimed = await step.run(`claim-${site.siteId}`, () =>
            claimNextKeyword(prisma, site.siteId, organizationId),
          );
          if (!claimed) {
            results.push({ siteId: site.siteId, name: site.name, reason: 'no_queued_keywords' });
            continue;
          }

          await step.sendEvent(`dispatch-${site.siteId}`, {
            name: PIPELINE_EVENTS.keywordClaimed,
            data: {
              siteId: site.siteId,
              keywordId: claimed.id,
              term: claimed.term,
              source: claimed.source,
              claimedAt: new Date().toISOString(),
              tickId: runId,
            },
          });
          results.push({
            siteId: site.siteId,
            name: site.name,
            reason: 'ok',
            claimed: claimed.term,
          });
        }
        organizations.push({
          organizationId,
          reclaimed: plan.reclaimed,
          sites: results.length,
          results,
        });
      } catch (e) {
        // Isolated: one organisation's failure must not stop the others' ticks.
        logger.warn(
          { organizationId, error: e instanceof Error ? e.message : 'unknown' },
          'autopilot tick failed for an organisation',
        );
        organizations.push({ organizationId, failed: true });
      }
    }

    // Returned verbatim so the Inngest dev UI explains an idle autopilot
    // instead of looking broken.
    return { organizations };
  },
);
