import type { ReactNode } from 'react';
import {
  articleWhere,
  getSettings,
  listOpenClientRequests,
  mediaAssetWhere,
  prisma,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { STUDIO_ENABLED } from '@/lib/features';
import { inboxCount } from '@/lib/inbox';
import { signOutAction } from '@/server/auth-actions';
import { BrandSwitcher } from '@/components/brand-switcher';
import { PageSlot } from '@/components/page-slot';
import { DashboardSidebar } from '@/components/dashboard-sidebar';
import { Badge, buttonClass } from '@/components/ui';

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const actor = await requireActor();
  const [user, brandContext] = await Promise.all([
    prisma.user.findUnique({
      where: { id: actor.id },
      select: { email: true },
    }),
    getActiveBrandContext(actor),
  ]);

  const { scope } = brandContext;
  const aFilter = articleWhere(scope);
  const assetFilter = mediaAssetWhere(scope);

  const [pendingArticles, pendingAssets, settings, clientRequests] = await Promise.all([
    prisma.article.count({
      where: { ...aFilter, status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] } },
    }),
    prisma.mediaAsset.count({
      where: { ...assetFilter, status: { in: ['PENDING_REVIEW', 'CHANGES_REQUESTED'] } },
    }),
    getSettings(prisma, actor.organizationId),
    // For every brand: a client is waiting, whichever brand is picked.
    listOpenClientRequests(prisma, actor),
  ]);

  return (
    <div className="min-h-dvh bg-bg text-fg lg:flex">
      <DashboardSidebar
        inboxCount={inboxCount(
          pendingArticles + pendingAssets,
          clientRequests,
          brandContext.activeBrandId,
        )}
        autopilotEnabled={settings.autopilot_enabled}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-2.5 sm:px-7">
          {/* With a single brand there is nothing to switch between. */}
          {STUDIO_ENABLED || brandContext.brands.length > 1 ? (
            <BrandSwitcher
              brands={brandContext.brands}
              activeBrandId={brandContext.activeBrandId}
            />
          ) : null}
          <div className="ml-auto flex items-center gap-3.5 text-[13px] text-muted">
            <Badge tone="pill">{actor.role}</Badge>
            <span className="hidden max-w-[220px] truncate sm:inline">{user?.email}</span>
            <form action={signOutAction}>
              <button
                type="submit"
                className={buttonClass({
                  variant: 'secondary',
                  size: 'sm',
                  className: 'bg-transparent',
                })}
              >
                Sign out
              </button>
            </form>
          </div>
        </header>
        <main className="mx-auto w-full max-w-[1240px] flex-1 min-w-0 px-4 py-6 sm:px-7 sm:py-8">
          <PageSlot>{children}</PageSlot>
        </main>
      </div>
    </div>
  );
}
