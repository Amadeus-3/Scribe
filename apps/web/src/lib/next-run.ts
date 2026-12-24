interface SiteSlot {
  /** The site may start an article at the next check. */
  ready: boolean;
  /** When spacing next allows one. It can be past if something else holds it. */
  nextAt: Date | null;
}

const DAY = new Intl.DateTimeFormat('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' });

/** When autopilot next writes for any of these sites, as short text. */
export function describeNextRun(sites: SiteSlot[], now: Date): string {
  if (sites.some((site) => site.ready)) return 'soon';
  const next = sites
    .flatMap((site) => (site.nextAt && site.nextAt > now ? [site.nextAt] : []))
    .sort((a, b) => a.getTime() - b.getTime())[0];
  return next ? `${DAY.format(next)}, ${next.toISOString().slice(11, 16)} UTC` : '—';
}
