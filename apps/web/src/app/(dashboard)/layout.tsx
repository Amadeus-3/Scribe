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
import { DashboardSidebar } from '@/components/dashboard-sidebar';
import { StudioIcon } from '@/components/studio-icons';
import '@/app/studio.css';

export default async function DashboardLayout({ children }: { children: ReactNode }) {
  const actor = await requireActor();
  const [user, brandContext] = await Promise.all([
    prisma.user.findUnique({
      where: { id: actor.id },
      select: { email: true, name: true },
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
    <div className="studio min-h-dvh bg-bg text-fg lg:flex">
      <DashboardSidebar
        inboxCount={inboxCount(
          pendingArticles + pendingAssets,
          clientRequests,
          brandContext.activeBrandId,
        )}
        autopilotEnabled={settings.autopilot_enabled}
      />
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="studio-bar">
          {/* With a single brand there is nothing to switch between. */}
          {STUDIO_ENABLED || brandContext.brands.length > 1 ? (
            <BrandSwitcher
              brands={brandContext.brands}
              activeBrandId={brandContext.activeBrandId}
            />
          ) : null}
          <div className="studio-user">
            <span className="studio-avatar" aria-hidden="true">
              {(user?.name?.trim() || user?.email || 'P').slice(0, 1).toUpperCase()}
            </span>
            <div className="hidden sm:grid">
              <span className="max-w-[210px] truncate font-semibold text-sm" title={user?.email}>
                {user?.name || user?.email}
              </span>
              <span className="text-xs text-muted capitalize">{actor.role.toLowerCase()}</span>
            </div>
            <form action={signOutAction}>
              <button
                type="submit"
                title="Sign out"
                aria-label="Sign out"
                className="flex items-center justify-center size-11 rounded-full hover:bg-panel-2 text-muted hover:text-fg"
              >
                <StudioIcon name="signout" size={17} />
              </button>
            </form>
          </div>
        </header>
        <main className="studio-main mx-auto w-full min-w-0 flex-1">{children}</main>
      </div>
    </div>
  );
}
