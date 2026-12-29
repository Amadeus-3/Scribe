import Link from 'next/link';
import {
  AssetKind,
  BLOG_CHANNEL,
  CALENDAR_STAGES,
  CalendarDateSchema,
  can,
  defaultTemplateForKind,
  listCalendar,
  listFormatProfiles,
  prisma,
  siteWhere,
  todayIn,
  type CalendarEntry,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { calendarDays, shiftView, viewTitle, type CalendarView } from '@/lib/calendar-days';
import { AutoRefresh } from '@/components/auto-refresh';
import { CalendarBoard } from '@/components/calendar-board';
import { CalendarFilters } from '@/components/calendar-filters';
import { PageHeader, buttonClass } from '@/components/ui';

const CHANNELS = [
  { value: BLOG_CHANNEL, label: 'Blog' },
  { value: 'instagram', label: 'Instagram' },
  { value: 'tiktok', label: 'TikTok' },
  { value: 'youtube', label: 'YouTube' },
  { value: 'linkedin', label: 'LinkedIn' },
  { value: 'facebook', label: 'Facebook' },
  { value: 'x', label: 'X' },
  { value: 'slides', label: 'Slides' },
];

const STAGE_LABELS: Record<(typeof CALENDAR_STAGES)[number], string> = {
  idea: 'Ideas',
  making: 'In progress',
  review: 'To review',
  approved: 'Approved',
  posted: 'Posted',
  failed: 'Needs attention',
};

type SearchParams = Record<string, string | string[] | undefined>;

export default async function CalendarPage({
  searchParams,
}: {
  searchParams: Promise<SearchParams>;
}) {
  const params = await searchParams;
  const actor = await requireActor();
  const { brands, activeBrand, scope } = await getActiveBrandContext(actor);

  const today = todayIn(activeBrand?.timezone ?? brands[0]?.timezone ?? 'UTC');
  const view: CalendarView = params.view === 'week' ? 'week' : 'month';
  const requested = CalendarDateSchema.safeParse(params.date);
  const date = requested.success ? requested.data : today;
  const channel = CHANNELS.find((c) => c.value === params.channel)?.value ?? '';
  const stage = CALENDAR_STAGES.find((s) => s === params.stage) ?? '';

  const days = calendarDays(view, date);
  const from = days[0]?.date ?? date;
  const to = days.at(-1)?.date ?? date;
  const [calendar, sites] = await Promise.all([
    listCalendar(prisma, actor, { from, to }, scope),
    prisma.site.findMany({
      where: siteWhere(scope),
      select: { id: true, name: true, brandId: true },
      orderBy: { createdAt: 'asc' },
    }),
  ]);
  const visible = (entry: CalendarEntry) =>
    (!channel || entry.channels.includes(channel)) && (!stage || entry.stage === stage);
  const entries = calendar.entries.filter(visible);
  const unscheduled = calendar.unscheduled.filter(visible);
  const working = [...entries, ...unscheduled].some((entry) => entry.stage === 'making');

  const planBrands = (activeBrand ? [activeBrand] : brands).filter((b) => b.status === 'ACTIVE');
  const query = { view, date, channel, stage };
  const href = (patch: Partial<typeof query>) =>
    `/calendar?${new URLSearchParams({ ...query, ...patch })}`;
  const heading = viewTitle(view, date);
  const split = heading.lastIndexOf(' ');
  const navClass = buttonClass({ variant: 'secondary', size: 'sm' });

  return (
    <div className="space-y-6">
      {working ? <AutoRefresh /> : null}
      <PageHeader
        eyebrow={activeBrand ? `Calendar · ${activeBrand.name}` : 'Editorial calendar'}
        lead={heading.slice(0, split)}
        title={heading.slice(split + 1)}
        description="Plan posts, videos and articles, then start writing when you are ready."
        actions={
          <Link href="/calendar/share" className={navClass}>
            Client approval
          </Link>
        }
      />

      <div className="flex flex-wrap items-center justify-between gap-3">
        <nav aria-label="Calendar" className="flex flex-wrap gap-2">
          <Link href={href({ date: shiftView(view, date, -1) })} className={navClass}>
            Previous
          </Link>
          <Link href={href({ date: today })} className={navClass}>
            Today
          </Link>
          <Link href={href({ date: shiftView(view, date, 1) })} className={navClass}>
            Next
          </Link>
          <Link href={href({ view: view === 'month' ? 'week' : 'month' })} className={navClass}>
            {view === 'month' ? 'Week view' : 'Month view'}
          </Link>
        </nav>
        <CalendarFilters
          query={query}
          channels={CHANNELS}
          stages={CALENDAR_STAGES.map((value) => ({ value, label: STAGE_LABELS[value] }))}
        />
      </div>

      <CalendarBoard
        days={days}
        today={today}
        entries={entries}
        unscheduled={unscheduled}
        week={view === 'week'}
        showBrand={!activeBrand && brands.length > 1}
        options={{
          brands: planBrands.map((brand) => ({
            id: brand.id,
            name: brand.name,
            language: brand.languages[0] ?? 'en',
          })),
          sites,
          channels: Object.fromEntries(
            Object.values(AssetKind).map((kind) => [
              kind,
              listFormatProfiles(kind).map(({ id, label }) => ({
                id,
                label,
                preselected: defaultTemplateForKind(kind).formatProfiles.includes(id),
              })),
            ]),
          ),
        }}
        can={{
          plan: can(actor.role, 'asset.create') && planBrands.length > 0,
          move: can(actor.role, 'asset.edit'),
          startArticles: can(actor.role, 'article.create'),
        }}
      />
    </div>
  );
}
