import Link from 'next/link';
import type { ClientRequest } from '@scribe/core';
import { buttonClass } from '@/components/ui';

/** Clients waiting for a change. Shown before the review queue: they are outside the team. */
export function ClientRequests({ requests }: { requests: ClientRequest[] }) {
  if (requests.length === 0) return null;
  return (
    <section
      aria-labelledby="client-requests"
      className="rounded-[20px] border border-warn-line bg-warn-soft px-5 pb-2 pt-5"
    >
      <h2 id="client-requests" className="text-[17px] font-semibold tracking-[-0.03em] text-fg">
        Your clients asked for changes ({requests.length})
      </h2>
      <ul className="mt-2 divide-y divide-warn-line">
        {requests.map((request) => (
          <li
            key={`${request.type}:${request.pieceId}`}
            className="flex flex-wrap items-center justify-between gap-3 py-3"
          >
            <div className="min-w-0 flex-[1_1_300px] text-sm">
              <p className="font-semibold text-fg">
                {request.title}{' '}
                <span className="font-normal text-muted">for {request.brandName}</span>
              </p>
              <p dir="auto" className="mt-0.5 line-clamp-3 break-words text-muted">
                {request.clientName}: {request.comment}
              </p>
            </div>
            <Link
              href={`/${request.type === 'asset' ? 'assets' : 'articles'}/${request.pieceId}`}
              className={buttonClass({ variant: 'secondary', size: 'sm' })}
            >
              Open
            </Link>
          </li>
        ))}
      </ul>
    </section>
  );
}
