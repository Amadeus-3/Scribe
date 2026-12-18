'use client';

import { useState } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { ScribeWordmark } from '@/components/brand';
import { NavLink } from '@/components/nav-link';
import { STUDIO_ENABLED } from '@/lib/features';

export function DashboardSidebar({
  inboxCount,
  autopilotEnabled,
}: {
  inboxCount: number;
  autopilotEnabled: boolean;
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const closeMenu = () => setMenuOpen(false);

  return (
    <aside className="flex flex-col border-b border-border bg-panel px-3 py-2 lg:w-[248px] lg:shrink-0 lg:gap-5 lg:border-b-0 lg:border-r lg:px-3.5 lg:py-4">
      <div className="flex items-center justify-between gap-2.5 px-1.5">
        <Link
          href="/"
          onClick={closeMenu}
          aria-label="Scribe dashboard"
          className="inline-flex min-h-11 items-center text-fg no-underline"
        >
          <ScribeWordmark size="md" />
        </Link>
        <button
          type="button"
          aria-label="Menu"
          aria-controls="main-nav"
          aria-expanded={menuOpen}
          onClick={() => setMenuOpen((prev) => !prev)}
          className="inline-flex size-11 cursor-pointer items-center justify-center rounded-[4px] border border-border-field bg-transparent text-fg lg:hidden"
        >
          <svg
            width="18"
            height="18"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
          >
            <path d="M4 7h16M4 12h16M4 17h16" />
          </svg>
        </button>
      </div>

      <nav
        id="main-nav"
        aria-label="Main"
        className={clsx('flex-col gap-4', menuOpen ? 'my-3 flex' : 'hidden lg:flex')}
      >
        <div className="grid gap-0.5">
          <NavLink href="/inbox" badge={inboxCount} onNavigate={closeMenu}>
            Inbox
          </NavLink>
          <NavLink href="/articles" onNavigate={closeMenu}>
            Articles
          </NavLink>
          <NavLink href="/sites" onNavigate={closeMenu}>
            Sites
          </NavLink>
          <NavLink href="/settings" alsoActiveOn={['/team', '/audit']} onNavigate={closeMenu}>
            Settings
          </NavLink>
        </div>

        {STUDIO_ENABLED ? (
          <div className="grid gap-0.5">
            <div className="px-2.5 pb-1 font-mono text-[11px] uppercase tracking-[0.1em] text-caption">
              Studio
            </div>
            <NavLink href="/calendar" onNavigate={closeMenu}>
              Calendar
            </NavLink>
            <NavLink href="/campaigns" onNavigate={closeMenu}>
              Campaigns
            </NavLink>
            <NavLink href="/assets" onNavigate={closeMenu}>
              Assets
            </NavLink>
            <NavLink href="/media" onNavigate={closeMenu}>
              Media
            </NavLink>
            <NavLink href="/brands" onNavigate={closeMenu}>
              Brands
            </NavLink>
          </div>
        ) : null}
      </nav>

      <div className="mt-auto hidden rounded-[4px] border border-border p-3 text-xs leading-5 text-muted lg:block">
        {autopilotEnabled ? (
          <>
            <div className="flex items-center gap-1.5 font-mono text-[11px] text-accent">
              <span className="size-[7px] rounded-full bg-accent" aria-hidden="true" />
              <span>Autopilot running</span>
            </div>
            <div className="mt-1">Drafts stop at your inbox for signature.</div>
          </>
        ) : (
          <>
            <div className="flex items-center gap-1.5 font-mono text-[11px] text-muted">
              <span className="size-[7px] rounded-full border border-muted" aria-hidden="true" />
              <span>Autopilot off</span>
            </div>
            <div className="mt-1">Finish setup or turn it on in Settings.</div>
          </>
        )}
      </div>
    </aside>
  );
}
