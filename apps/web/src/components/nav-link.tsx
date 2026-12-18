'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import clsx from 'clsx';
import type { ReactNode } from 'react';
import { CaretIndicator } from '@/components/brand';

export function NavLink({
  href,
  children,
  badge,
  alsoActiveOn = [],
  onNavigate,
}: {
  href: string;
  children: ReactNode;
  badge?: number;
  /** Pages reached from this one that have no menu entry of their own. */
  alsoActiveOn?: string[];
  onNavigate?: () => void;
}) {
  const pathname = usePathname();
  const active = [href, ...alsoActiveOn].some((path) => pathname.startsWith(path));

  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      onClick={onNavigate}
      className={clsx(
        'flex min-h-11 items-center justify-between gap-2 rounded-[4px] text-sm transition',
        active
          ? 'bg-panel-2 px-2.5 font-semibold text-fg'
          : 'pl-[30px] pr-2.5 text-fg-soft hover:bg-panel-2/60 hover:text-fg',
      )}
    >
      <span className="flex min-w-0 items-center gap-2.5">
        {active ? <CaretIndicator size={10} /> : null}
        <span className="truncate">{children}</span>
      </span>
      {typeof badge === 'number' && badge > 0 ? (
        <span
          aria-label={`${badge} waiting`}
          className="rounded-[3px] bg-warn px-1.5 py-0.5 font-mono text-[11px] font-medium leading-none text-ink-950"
        >
          {badge}
        </span>
      ) : null}
    </Link>
  );
}
