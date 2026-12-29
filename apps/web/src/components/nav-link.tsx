'use client';

import Link from 'next/link';
import { usePathname } from 'next/navigation';
import { StudioIcon, type StudioIconName } from './studio-icons';

export function NavLink({
  href,
  label,
  icon,
  badge,
  onNavigate,
}: {
  href: string;
  label: string;
  icon: StudioIconName;
  badge?: number;
  onNavigate: () => void;
}) {
  const path = usePathname();
  const active =
    path === href ||
    path.startsWith(href + '/') ||
    (href === '/settings' && ['/team', '/audit'].includes(path));
  return (
    <Link
      href={href}
      aria-current={active ? 'page' : undefined}
      onClick={onNavigate}
      className="studio-nav-link"
    >
      <StudioIcon name={icon} />
      {label}
      {badge ? (
        <span className="studio-count" aria-label={badge + ' waiting'}>
          {badge}
        </span>
      ) : null}
    </Link>
  );
}
