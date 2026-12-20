import Link from 'next/link';
import {
  prisma,
  decidePacing,
  getSettings,
  listAutopilotSites,
  listAutopilotSitesBlockedOnStyleGuide,
  loadSiteThroughput,
  rollingWindowStart,
  type Actor,
  type PacingDecision,
} from '@scribe/core';
import { Card, Badge, buttonClass } from '@/components/ui';
import { GateLine } from '@/components/brand';
import { ActionForm } from '@/components/action-form';
import { runAutopilotNowAction } from '@/server/actions';

/**
 * What the autopilot is doing, and why it is not doing anything.
 *
 * The whole point: a cron that silently does nothing is indistinguishable from
 * a broken one. This runs the same pure `decidePacing` the tick runs, so the
 * reason shown here is the reason the tick will act on.
 */

const REASON_LABEL: Record<PacingDecision['reason'], string> = {
  ok: 'Drafting next tick',
  paused: 'Paused (0 / week)',
  outside_run_window: 'Outside run window',
  weekly_target_met: 'Weekly target met',
  unreviewed_backlog_full: 'Waiting on review',
  spacing_not_elapsed: 'Waiting next slot',
  no_queued_keywords: 'No keywords queued',
};

function formatShortWhen(date: Date | null): string {
  if (!date) return '—';
  return date.toISOString().slice(11, 16) + ' UTC';
}

export async function AutopilotPanel({ canRun, actor }: { canRun: boolean; actor: Actor }) {
  // Settings, sites and pacing are all the signed-in organisation's own.
  const { organizationId } = actor;
  const [settings, sites, blocked] = await Promise.all([
    getSettings(prisma, organizationId),
    listAutopilotSites(prisma, organizationId),
    listAutopilotSitesBlockedOnStyleGuide(prisma, organizationId),
  ]);

  const throughput = await loadSiteThroughput(
    prisma,
    organizationId,
    sites.map((site) => site.id),
    rollingWindowStart(new Date()),
  );

  const rows = sites.map((site) => {
    const stats = throughput.get(site.id);
    const target = site.articlesPerWeek ?? settings.autopilot_articles_per_week;
    const decision = decidePacing(
      {
        articlesPerWeek: target,
        maxUnreviewed: settings.autopilot_max_unreviewed,
        minSpacingMinutes: settings.autopilot_min_spacing_minutes,
        runWindow: settings.autopilot_run_window,
      },
      {
        now: new Date(),
        articlesInWindow: stats?.articlesInWindow ?? 0,
        lastArticleAt: stats?.lastArticleAt ?? null,
        unreviewed: stats?.unreviewed ?? 0,
        queuedKeywords: stats?.queuedKeywords ?? 0,
      },
    );
    return { site, target, stats, decision };
  });

  const earliestEligible = rows
    .map((r) => r.decision.detail.nextEligibleAt)
    .filter((d): d is Date => d instanceof Date)
    .sort((a, b) => a.getTime() - b.getTime())[0] ?? null;

  const isRunning = settings.autopilot_enabled && rows.length > 0;

  return (
    <Card
      title="Autopilot"
      actions={
        <span
          className={`inline-flex items-center gap-1.5 font-mono text-[11px] ${
            isRunning ? 'text-accent' : 'text-muted'
          }`}
        >
          <span
            aria-hidden="true"
            className={`size-[7px] rounded-full ${
              isRunning ? 'bg-accent' : 'border border-muted'
            }`}
          />
          <span>{settings.autopilot_enabled ? (rows.length > 0 ? 'running' : 'idle') : 'off'}</span>
        </span>
      }
    >
      <div className="grid gap-3.5">
        <GateLine />

        <div className="grid grid-cols-3 gap-2 text-xs text-muted">
          <div>
            <div>Next run</div>
            <div className="mt-0.5 font-mono text-[13px] font-medium text-fg">
              {isRunning ? formatShortWhen(earliestEligible) : '—'}
            </div>
          </div>
          <div>
            <div>Pace</div>
            <div className="mt-0.5 font-mono text-[13px] font-medium text-fg">
              {settings.autopilot_articles_per_week} / wk
            </div>
          </div>
          <div>
            <div>Ceiling</div>
            <div className="mt-0.5 font-mono text-[13px] font-medium text-fg">
              ≤ ${settings.per_article_cost_ceiling_usd.toFixed(2)}
            </div>
          </div>
        </div>

        <p className="text-[13px] leading-5 text-muted">
          Autopilot drafts, scores, and illustrates. It cannot publish: every article stops at your
          inbox.
        </p>

        {!settings.autopilot_enabled ? (
          <div className="grid gap-2.5 border-t border-border pt-3">
            <p className="text-xs leading-5 text-muted">
              Turn on autopilot in Settings, then opt in each site with a saved style guide.
            </p>
            <Link
              href="/settings"
              className={buttonClass({ variant: 'secondary', size: 'sm', className: 'w-full' })}
            >
              Open settings
            </Link>
          </div>
        ) : rows.length === 0 ? (
          <div className="grid gap-2.5 border-t border-border pt-3">
            <p className="text-xs leading-5 text-muted">
              No sites opted in yet. Enable autopilot on a site to start.
            </p>
            <Link
              href="/sites"
              className={buttonClass({ variant: 'secondary', size: 'sm', className: 'w-full' })}
            >
              Configure sites
            </Link>
          </div>
        ) : (
          <ul className="grid gap-2 border-t border-border pt-3">
            {rows.map(({ site, target, stats, decision }) => (
              <li
                key={site.id}
                className="rounded-[4px] border border-border bg-bg px-3 py-2.5"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate text-[13px] font-semibold text-fg">{site.name}</span>
                  <Badge tone={decision.slots === 1 ? 'default' : 'muted'}>
                    {REASON_LABEL[decision.reason]}
                  </Badge>
                </div>
                <div className="mt-1.5 grid grid-cols-2 gap-x-3 gap-y-0.5 font-mono text-[11px] text-muted">
                  <span>
                    wk {stats?.articlesInWindow ?? 0}/{target}
                  </span>
                  <span>
                    inbox {stats?.unreviewed ?? 0}
                    {settings.autopilot_max_unreviewed > 0
                      ? `/${settings.autopilot_max_unreviewed}`
                      : ''}
                  </span>
                  <span>queued {stats?.queuedKeywords ?? 0}</span>
                  <span>next {formatShortWhen(decision.detail.nextEligibleAt)}</span>
                </div>
              </li>
            ))}
          </ul>
        )}

        {blocked.length > 0 ? (
          <p className="rounded-[4px] border border-warn bg-warn/12 px-3 py-2 text-xs text-warn">
            Needs style guide: {blocked.map((site) => site.name).join(', ')}
          </p>
        ) : null}

        {canRun && settings.autopilot_enabled ? (
          <ActionForm
            action={runAutopilotNowAction}
            submitLabel="Run autopilot tick now"
            pendingLabel="Running tick…"
            submitVariant="secondary"
            className="border-t border-border pt-3"
          >
            <input type="hidden" name="siteId" value="" />
          </ActionForm>
        ) : null}
      </div>
    </Card>
  );
}
