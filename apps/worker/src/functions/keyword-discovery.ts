import {
  prisma,
  getSettings,
  listDiscoveryOrganizations,
  listDiscoverySites,
  runSiteDiscovery,
  systemActorFor,
  logger,
  DiscoveryRequestedDataSchema,
  PIPELINE_EVENTS,
} from '@scribe/core';
import { inngest } from '../inngest/client';
import { eventTenant } from './tenant';

/**
 * Weekly trending-topic discovery (opt-in). For each organisation it is OFF
 * unless that organisation's `discovery_cron_enabled` setting is true, and only
 * runs for its ACTIVE sites that have `discoveryEnabled`.
 *
 * The cron only REQUESTS discovery; `discoveryRun` below does the work. One
 * code path means one place for flow control, and the autopilot tick reuses it
 * to top up a site whose keyword buffer has run low.
 */
export const WEEKLY_DISCOVERY_CONFIG = {
  id: 'discovery-weekly',
  name: 'Weekly trending-topic discovery',
} as const;

export const weeklyKeywordDiscovery = inngest.createFunction(
  WEEKLY_DISCOVERY_CONFIG,
  { cron: '0 9 * * 1' },
  async ({ step }) => {
    const organizationIds = await step.run('list-organizations', () =>
      listDiscoveryOrganizations(prisma),
    );

    let sites = 0;
    const disabled: string[] = [];
    for (const organizationId of organizationIds) {
      const siteIds = await step.run(`list-sites-${organizationId}`, async () => {
        const settings = await getSettings(prisma, organizationId);
        if (!settings.discovery_cron_enabled) return null;
        return listDiscoverySites(prisma, organizationId);
      });
      if (siteIds === null) {
        disabled.push(organizationId);
        continue;
      }
      if (siteIds.length > 0) {
        await step.sendEvent(
          `request-discovery-${organizationId}`,
          siteIds.map((siteId) => ({
            name: PIPELINE_EVENTS.discoveryRequested,
            data: { siteId, reason: 'weekly_cron' as const },
          })),
        );
        sites += siteIds.length;
      }
    }

    return { organizations: organizationIds.length, sites, disabled };
  },
);

/**
 * Run discovery for one site, as the system actor of the site's organisation
 * (read from the database, so the API keys, settings and budget are that
 * organisation's). The audit log attributes it to the system (actorType
 * 'system', null actorId), never a human.
 *
 * Discovery only enqueues QUEUED keywords — it never drafts or publishes. The
 * autopilot tick is what turns a queued keyword into a draft.
 *
 * The per-site rate limit is the reason this is a separate function: the weekly
 * cron and a buffer-low tick can both ask for the same site on the same day,
 * and discovery costs money.
 */
export const DISCOVERY_RUN_CONFIG = {
  id: 'discovery-run',
  name: 'Run keyword discovery for a site',
  retries: 1,
  rateLimit: { limit: 1, period: '24h', key: 'event.data.siteId' },
} as const;

export const discoveryRun = inngest.createFunction(
  DISCOVERY_RUN_CONFIG,
  { event: PIPELINE_EVENTS.discoveryRequested },
  async ({ event, step }) => {
    const data = DiscoveryRequestedDataSchema.parse(event.data);

    return step.run(`discover-${data.siteId}`, async () => {
      const tenant = await eventTenant(prisma, { kind: 'site', id: data.siteId });
      if (!tenant) return { siteId: data.siteId, skipped: 'site_not_found' };
      try {
        const result = await runSiteDiscovery(
          prisma,
          systemActorFor(tenant.organizationId),
          data.siteId,
        );
        return { siteId: data.siteId, created: result.created, skipped: result.skipped };
      } catch (e) {
        // Isolated: a failing site must not stop the others, and discovery
        // failing is never a reason to hold up the pipeline.
        logger.warn(
          {
            siteId: data.siteId,
            organizationId: tenant.organizationId,
            reason: data.reason,
            error: e instanceof Error ? e.message : 'unknown',
          },
          'site discovery failed',
        );
        return { siteId: data.siteId, failed: true };
      }
    });
  },
);
