import Image from 'next/image';
import lake from '@/app/welcome/art/lake.webp';
import summit from '@/app/welcome/art/summit.webp';
import shoe from '@/app/welcome/art/shoe.webp';
import { StudioIcon } from '@/components/studio-icons';
import Link from 'next/link';
import {
  articleWhere,
  can,
  getSettings,
  keywordWhere,
  mediaAssetWhere,
  monthToDateSpendUsd,
  parseSeoReport,
  prisma,
  siteWhere,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { Card, Stat, StatusBadge, StepList, buttonClass } from '@/components/ui';
import { dashboardHeadline } from '@/lib/dashboard-headline';
import { STUDIO_ENABLED } from '@/lib/features';
import { GateLine } from '@/components/brand';
import { AutopilotPanel } from '@/components/autopilot-panel';

function formatDashboardDate(date: Date): string {
  return new Intl.DateTimeFormat('en-US', {
    weekday: 'long',
    day: 'numeric',
    month: 'short',
    timeZone: 'UTC',
  }).format(date);
}

function formatRelativeTime(date: Date): string {
  const diffMs = Date.now() - date.getTime();
  const mins = Math.floor(diffMs / 60000);
  if (mins < 60) return `${Math.max(1, mins)} m ago`;
  const hours = Math.floor(mins / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.floor(hours / 24);
  if (days === 1) return 'yesterday';
  if (days < 7) return `${days} d ago`;
  return date.toISOString().slice(0, 10);
}

function hostLabel(baseUrl: string, fallback: string): string {
  try {
    return new URL(baseUrl).host || fallback;
  } catch {
    return fallback;
  }
}

export default async function DashboardHome() {
  const actor = await requireActor();
  const { activeBrand, scope } = await getActiveBrandContext(actor);
  const sFilter = siteWhere(scope);
  const aFilter = articleWhere(scope);
  const kFilter = keywordWhere(scope);

  const [
    sites,
    configuredSites,
    sitesWithStyleGuide,
    queuedKeywords,
    articles,
    draftingCount,
    qaCount,
    pendingReview,
    published,
    failed,
    recent,
    spendThisMonth,
    settings,
    openRouterRows,
    pendingAssets,
  ] = await Promise.all([
    prisma.site.count({ where: sFilter }),
    prisma.site.count({ where: { ...sFilter, cmsCredentialsEnc: { not: null } } }),
    prisma.site.count({ where: { ...sFilter, styleGuide: { isNot: null } } }),
    prisma.keyword.count({ where: { ...kFilter, status: 'QUEUED' } }),
    prisma.article.count({ where: aFilter }),
    prisma.article.count({
      where: {
        ...aFilter,
        status: { in: ['QUEUED', 'BRIEFED', 'BRIEF_APPROVED', 'DRAFTING', 'DRAFTED'] },
      },
    }),
    prisma.article.count({
      where: { ...aFilter, status: { in: ['QA_PASSED', 'QA_FAILED'] } },
    }),
    prisma.article.count({
      where: { ...aFilter, status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] } },
    }),
    prisma.article.count({ where: { ...aFilter, status: 'PUBLISHED' } }),
    prisma.article.count({ where: { ...aFilter, status: 'PUBLISH_FAILED' } }),
    prisma.article.findMany({
      where: aFilter,
      orderBy: { updatedAt: 'desc' },
      take: 6,
      select: {
        id: true,
        title: true,
        status: true,
        updatedAt: true,
        qaReport: true,
        costUsd: true,
        site: { select: { name: true, baseUrl: true } },
      },
    }),
    monthToDateSpendUsd(prisma, new Date(), scope),
    getSettings(prisma, actor.organizationId),
    prisma.providerCredential.count({
      where: { organizationId: actor.organizationId, provider: 'openrouter' },
    }),
    prisma.mediaAsset.count({
      where: { ...mediaAssetWhere(scope), status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] } },
    }),
  ]);

  const hasApiKeys = openRouterRows > 0 || Boolean(process.env.OPENROUTER_API_KEY?.trim());
  const canRunAutopilot = can(actor.role, 'article.create');

  const headline = dashboardHeadline({
    waiting: pendingReview + pendingAssets,
    failed,
    canCreate: canRunAutopilot,
  });
  const studioHeader = (
    <section className="studio-hero">
      <div className="min-w-0">
        <div className="studio-label studio-eyebrow">
          <StudioIcon name="spark" size={18} />
          {activeBrand?.name ?? 'Overview'} · {formatDashboardDate(new Date())}
        </div>
        <h1>
          {headline.lead}{' '}
          <em>
            {headline.emphasis}
            <svg viewBox="0 0 300 26" aria-hidden="true" preserveAspectRatio="none">
              <path
                d="M4 20 Q105 -3 294 11"
                pathLength="1"
                stroke="currentColor"
                strokeWidth="6"
                strokeLinecap="round"
                fill="none"
              />
            </svg>
          </em>
        </h1>
        <div className="flex flex-wrap gap-2.5">
          <Link href={headline.action.href} className={buttonClass()}>
            {headline.action.label} <StudioIcon name="arrow" />
          </Link>
          {STUDIO_ENABLED && can(actor.role, 'campaign.create') && (
            <Link href="/campaigns" className={buttonClass({ variant: 'secondary' })}>
              New campaign
            </Link>
          )}
          {canRunAutopilot && headline.action.href !== '/sites' && (
            <Link href="/sites" className={buttonClass({ variant: 'secondary' })}>
              Create article
            </Link>
          )}
        </div>
      </div>
      <div className="studio-prints" aria-hidden="true">
        {[lake, summit, shoe].map((photo) => (
          <Image src={photo} key={photo.src} alt="" unoptimized />
        ))}
      </div>
    </section>
  );

  // First-run state
  if (articles === 0) {
    const step1Done = configuredSites > 0;
    const step2Done = sitesWithStyleGuide > 0;
    const step3Done = hasApiKeys;
    const step4Done = queuedKeywords > 0;

    return (
      <div className="flex flex-col gap-6">
        {studioHeader}
        <h2 className="text-2xl font-semibold tracking-tight">Set up your first article</h2>

        <div className="flex flex-wrap items-start gap-5">
          <section className="min-w-0 flex-[999_1_520px] studio-surface border border-border bg-panel p-2">
            <h2 className="sr-only">Setup steps</h2>
            <StepList
              steps={[
                {
                  label: 'Connect a site',
                  description: step1Done
                    ? `Done · ${configuredSites} site${configuredSites === 1 ? '' : 's'} with CMS credentials saved`
                    : 'Add your website address and your WordPress or Strapi login',
                  href: '/sites',
                  done: step1Done,
                  actionLabel: step1Done ? 'Edit' : 'Connect site',
                },
                {
                  label: 'Save a style guide',
                  description: 'Tone, audience, banned words, internal links',
                  href: '/sites',
                  done: step2Done,
                  actionLabel: step2Done ? 'Edit' : 'Write style guide',
                },
                {
                  label: 'Add your OpenRouter key',
                  description: 'One key for text, pictures, voice, music and video',
                  href: '/settings',
                  done: step3Done,
                  actionLabel: step3Done ? 'Edit' : 'Open settings',
                },
                {
                  label: 'Seed keywords',
                  description: 'Paste a list; one keyword becomes one article',
                  href: '/sites',
                  done: step4Done,
                  actionLabel: step4Done ? 'Edit' : 'Add keywords',
                },
              ]}
            />
          </section>

          <div className="flex min-w-0 flex-[1_1_300px] flex-col gap-5">
            <Card title="Before publication">
              <div className="grid gap-3">
                <GateLine />
                <p className="text-[13px] leading-[1.55] text-muted">
                  Autopilot briefs, drafts, and checks each article. Then it stops. Only an Admin or
                  Editor can approve. Before you sign, Plurafold tells you whether it goes live or
                  is saved as a draft in your CMS.
                </p>
              </div>
            </Card>
            <AutopilotPanel canRun={canRunAutopilot} actor={actor} />
          </div>
        </div>
      </div>
    );
  }

  const budget = settings.monthly_budget_usd;
  const spendPct = budget > 0 ? Math.round((spendThisMonth / budget) * 100) : 0;
  const approxDays =
    settings.autopilot_articles_per_week > 0
      ? Math.max(1, Math.round((queuedKeywords / settings.autopilot_articles_per_week) * 7))
      : null;

  return (
    <div className="flex flex-col gap-6">
      {studioHeader}

      <div className="studio-stats">
        <Stat
          icon="sites"
          label="Sites"
          value={sites}
          description={`${configuredSites} with CMS credentials`}
        />
        <Stat
          icon="articles"
          label="Queued keywords"
          value={queuedKeywords}
          valueTone="blue"
          description={
            approxDays !== null && queuedKeywords > 0
              ? `About ${approxDays} days of drafts`
              : 'Waiting for article ideas'
          }
        />
        <Stat
          icon="published"
          label="Published / failed"
          value={
            <>
              <span>{published}</span>{' '}
              <span className={failed > 0 ? 'text-lg text-danger' : 'text-lg text-muted'}>
                / {failed}
              </span>
            </>
          }
          description="Sent to CMS · retryable"
        />
        <Stat
          icon="budget"
          label="AI spend (month)"
          value={`$${spendThisMonth.toFixed(2)}`}
          progress={
            budget > 0
              ? { pct: spendPct, label: `${spendPct}% of $${budget.toFixed(0)} budget used` }
              : undefined
          }
          description={budget > 0 ? `of $${budget.toFixed(2)} budget` : 'no monthly budget set'}
        />
      </div>

      <Card title="Article pipeline">
        <ol className="studio-pipeline">
          <li>
            Queued <strong>{queuedKeywords}</strong>
          </li>
          <li>
            Drafting <strong>{draftingCount}</strong>
          </li>
          <li>
            QA <strong>{qaCount}</strong>
          </li>
          <li>
            <Link href="/inbox">
              Review <strong>{pendingReview}</strong>
            </Link>
          </li>
          <li>
            <Link href="/articles">
              Published <strong>{published}</strong>
            </Link>
          </li>
        </ol>
      </Card>

      <div className="flex flex-wrap items-start gap-5">
        <Card
          title="Recent articles"
          padded={false}
          className="min-w-0 flex-[999_1_520px]"
          actions={
            <Link
              href="/articles"
              className="inline-flex min-h-11 items-center text-[13px] font-semibold text-accent no-underline hover:text-fg"
            >
              View all
            </Link>
          }
        >
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-border text-left font-mono text-[11px] uppercase tracking-[0.06em] text-muted">
                  <th scope="col" className="px-5 py-2.5 font-medium">
                    Article
                  </th>
                  <th scope="col" className="px-2.5 py-2.5 font-medium">
                    SEO
                  </th>
                  <th scope="col" className="px-2.5 py-2.5 font-medium">
                    Cost
                  </th>
                  <th scope="col" className="px-5 py-2.5 font-medium">
                    State
                  </th>
                </tr>
              </thead>
              <tbody>
                {recent.map((article) => {
                  const seo = parseSeoReport(article.qaReport);
                  const cost = Number(article.costUsd ?? 0);
                  const siteHost = hostLabel(article.site.baseUrl, article.site.name);
                  return (
                    <tr key={article.id} className="border-t border-panel-2">
                      <td className="px-5 py-3">
                        <Link
                          href={`/articles/${article.id}`}
                          className="font-bold text-fg no-underline hover:text-accent"
                        >
                          {article.title ?? 'Untitled article'}
                        </Link>
                        <div className="mt-0.5 font-mono text-[11px] text-muted">
                          {siteHost} · {formatRelativeTime(article.updatedAt)}
                        </div>
                      </td>
                      <td className="px-2.5 py-3 font-mono text-fg">{seo ? seo.score : '—'}</td>
                      <td className="px-2.5 py-3 font-mono text-fg">${cost.toFixed(2)}</td>
                      <td className="px-5 py-3">
                        <StatusBadge status={article.status} />
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </Card>

        <div className="min-w-0 flex-[1_1_280px]">
          <AutopilotPanel canRun={canRunAutopilot} actor={actor} />
        </div>
      </div>
    </div>
  );
}
