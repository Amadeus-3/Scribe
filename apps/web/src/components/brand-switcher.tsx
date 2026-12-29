'use client';

import { useTransition } from 'react';
import { useRouter } from 'next/navigation';
import type { BrandDTO } from '@scribe/core';
import { setActiveBrandAction } from '@/server/actions';

export function BrandSwitcher({
  brands,
  activeBrandId,
}: {
  brands: BrandDTO[];
  activeBrandId: string | null;
}) {
  const router = useRouter();
  const [pending, startTransition] = useTransition();
  const activeBrand = brands.find((b) => b.id === activeBrandId) ?? null;
  const monogram = activeBrand ? activeBrand.name.trim().slice(0, 1).toUpperCase() || 'B' : 'A';

  return (
    <div className="relative inline-flex min-w-0 h-11 items-center rounded-full border border-border bg-panel pl-2 pr-3 transition focus-within:outline-2 focus-within:outline-offset-2 focus-within:outline-accent">
      <span
        aria-hidden="true"
        className="flex size-7 shrink-0 items-center justify-center rounded-full bg-[#ffe2d6] text-xs font-bold text-accent"
      >
        {monogram}
      </span>
      <label htmlFor="brand-switcher" className="sr-only">
        Active brand
      </label>
      <select
        id="brand-switcher"
        aria-label="Active brand"
        value={activeBrandId ?? 'all'}
        disabled={pending}
        onChange={(event) => {
          const next = event.target.value;
          startTransition(async () => {
            await setActiveBrandAction(next);
            router.refresh();
          });
        }}
        className="h-full min-w-0 truncate max-w-[220px] cursor-pointer appearance-none bg-transparent pl-2.5 pr-6 text-sm font-semibold text-fg outline-none focus-visible:outline-none disabled:opacity-60"
      >
        <option value="all" className="bg-panel text-fg">
          All brands ({brands.length})
        </option>
        {brands.map((brand) => (
          <option key={brand.id} value={brand.id} className="bg-panel text-fg">
            {brand.name}
            {brand.status !== 'ACTIVE' ? ` (${brand.status.toLowerCase()})` : ''}
          </option>
        ))}
      </select>
      <svg
        width="14"
        height="14"
        viewBox="0 0 24 24"
        fill="none"
        stroke="currentColor"
        strokeWidth="2"
        aria-hidden="true"
        className="pointer-events-none absolute right-3 text-muted"
      >
        <path d="M7 10l5 5 5-5" />
      </svg>
    </div>
  );
}
