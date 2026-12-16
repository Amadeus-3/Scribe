'use client';

import { useRouter } from 'next/navigation';
import { inputClass } from '@/components/ui';

/** Filters live in the URL, so a filtered calendar can be bookmarked or shared. */
export function CalendarFilters({
  query,
  channels,
  stages,
}: {
  query: { view: string; date: string; channel: string; stage: string };
  channels: Array<{ value: string; label: string }>;
  stages: Array<{ value: string; label: string }>;
}) {
  const router = useRouter();
  const go = (patch: Partial<typeof query>) =>
    router.push(`/calendar?${new URLSearchParams({ ...query, ...patch })}`);

  return (
    <div className="grid grid-cols-2 gap-2">
      {(
        [
          ['channel', 'All channels', channels],
          ['stage', 'All stages', stages],
        ] as const
      ).map(([name, all, items]) => (
        <select
          key={name}
          aria-label={name === 'channel' ? 'Filter by channel' : 'Filter by stage'}
          value={query[name]}
          onChange={(event) => go({ [name]: event.target.value })}
          className={inputClass}
        >
          <option value="">{all}</option>
          {items.map((item) => (
            <option key={item.value} value={item.value}>
              {item.label}
            </option>
          ))}
        </select>
      ))}
    </div>
  );
}
