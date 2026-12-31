'use client';

import { useState } from 'react';
import Link from 'next/link';
import { PlurafoldWordmark } from '@/components/brand';
import { NavLink } from '@/components/nav-link';
import { STUDIO_ENABLED } from '@/lib/features';
import { StudioIcon } from './studio-icons';

const groups = [
  [
    'Workspace',
    [
      ['/', 'Overview', 'overview'],
      ['/inbox', 'Inbox', 'inbox'],
      ['/calendar', 'Calendar', 'calendar'],
    ],
  ],
  [
    'Content',
    [
      ['/campaigns', 'Campaigns', 'campaigns'],
      ['/articles', 'Articles', 'articles'],
      ['/assets', 'Assets', 'assets'],
      ['/media', 'Media library', 'media'],
    ],
  ],
  [
    'Manage',
    [
      ['/brands', 'Brands', 'brands'],
      ['/sites', 'Sites', 'sites'],
      ['/settings', 'Settings', 'settings'],
      ['/guide', 'Guide', 'guide'],
    ],
  ],
] as const;
const alwaysVisible = new Set(['/', '/inbox', '/articles', '/sites', '/settings', '/guide']);

export function DashboardSidebar({
  inboxCount,
  autopilotEnabled,
}: {
  inboxCount: number;
  autopilotEnabled: boolean;
}) {
  const [open, setOpen] = useState(false);
  const close = () => setOpen(false);
  return (
    <aside
      className="studio-sidebar"
      onKeyDown={(e) => {
        if (e.key === 'Escape') close();
      }}
    >
      <div className="studio-masthead">
        <Link
          href="/"
          onClick={close}
          aria-label="Plurafold dashboard"
          className="inline-flex items-center min-h-11"
        >
          <PlurafoldWordmark size="lg" variant="paper" />
        </Link>
        <button
          type="button"
          aria-label="Menu"
          aria-controls="main-nav"
          aria-expanded={open}
          onClick={() => setOpen(!open)}
          className="lg:hidden flex items-center justify-center size-11 rounded-full border border-border"
        >
          <svg
            width="22"
            height="22"
            viewBox="0 0 24 24"
            aria-hidden="true"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
          >
            <path d={open ? 'M5 5l14 14M5 19 19 5' : 'M3 8h18M3 16h18'} />
          </svg>
        </button>
      </div>
      <nav id="main-nav" aria-label="Main" className={open ? 'block' : 'hidden lg:block'}>
        {groups.map(([group, links]) => (
          <div key={group} className="studio-nav-group">
            <div className="studio-label">{group}</div>
            {links.map(([href, label, icon]) =>
              STUDIO_ENABLED || alwaysVisible.has(href) ? (
                <NavLink
                  key={href}
                  href={href}
                  label={label}
                  icon={icon}
                  badge={href === '/inbox' ? inboxCount : undefined}
                  onNavigate={close}
                />
              ) : null,
            )}
          </div>
        ))}
      </nav>
      <Link href="/settings#autopilot" className="studio-auto hidden lg:flex">
        <StudioIcon name="spark" size={17} />
        Autopilot
        <span data-on={autopilotEnabled}>{autopilotEnabled ? 'On' : 'Off'}</span>
      </Link>
    </aside>
  );
}
