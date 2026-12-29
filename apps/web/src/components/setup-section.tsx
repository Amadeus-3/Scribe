'use client';

import { useState, type ReactNode } from 'react';

/**
 * One foldable part of a site's setup. It starts open only when it still needs
 * attention. Open state lives here rather than following the server, so saving
 * never snaps the section shut before the person has read the result.
 */
export function SetupSection({
  id,
  title,
  description,
  status,
  needsAttention = false,
  children,
}: {
  id: string;
  title: string;
  description: string;
  /** Short state shown on the closed row, e.g. a badge. */
  status?: ReactNode;
  needsAttention?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(needsAttention);
  return (
    <details
      id={id}
      open={open}
      onToggle={(event) => setOpen(event.currentTarget.open)}
      className="group/section min-w-0 scroll-mt-4 studio-surface border border-border bg-panel"
    >
      <summary className="flex cursor-pointer list-none items-center justify-between gap-4 px-5 py-4 [&::-webkit-details-marker]:hidden">
        <span className="min-w-0">
          <span className="block text-base font-bold text-fg">{title}</span>
          <span className="mt-0.5 block text-[13px] leading-5 text-muted">{description}</span>
        </span>
        <span className="flex shrink-0 items-center gap-3">
          {status}
          <svg
            width="16"
            height="16"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
            className="text-muted transition-transform group-open/section:rotate-180"
          >
            <path d="M7 10l5 5 5-5" />
          </svg>
        </span>
      </summary>
      <div className="border-t border-border p-5">{children}</div>
    </details>
  );
}
