'use client';

import { useEffect, useState } from 'react';
import Link from 'next/link';
import { useRouter } from 'next/navigation';
import clsx from 'clsx';
import type { ArticlePublishStatusDTO } from '@scribe/core';
import { CrossMark, Spinner } from '@/components/brand';

const POLL_MS = 2_000;
/** Slightly longer than the server's own grace period, so the server decides first. */
const GIVE_UP_MS = 90_000;

/**
 * Follows an approved article to the CMS and says plainly where it ended up.
 * Shown on the next draft (or the inbox) right after approving, and on the
 * article's own page, so the outcome never depends on the reviewer reloading.
 */
export function SendStatus({
  initial,
  onArticlePage = false,
}: {
  initial: ArticlePublishStatusDTO;
  /** On the article's own page: refresh it once settled, and drop the "open" link. */
  onArticlePage?: boolean;
}) {
  const router = useRouter();
  const [status, setStatus] = useState(initial);
  const [gaveUp, setGaveUp] = useState(false);
  const { articleId } = initial;
  const sending = status.phase === 'sending' && !gaveUp;

  useEffect(() => {
    if (!sending) return;
    const startedAt = Date.now();
    let cancelled = false;
    let timer: ReturnType<typeof setTimeout>;

    const poll = async () => {
      try {
        const res = await fetch(`/api/articles/${articleId}/publish-status`, {
          cache: 'no-store',
        });
        if (res.ok) {
          const next = (await res.json()) as ArticlePublishStatusDTO;
          if (cancelled) return;
          if (next.phase !== 'sending') {
            setStatus(next);
            if (onArticlePage) router.refresh();
            return;
          }
        }
      } catch {
        // A dropped request says nothing about the article; ask again.
      }
      if (cancelled) return;
      if (Date.now() - startedAt > GIVE_UP_MS) {
        setGaveUp(true);
        return;
      }
      timer = setTimeout(poll, POLL_MS);
    };

    timer = setTimeout(poll, POLL_MS);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [sending, articleId, onArticlePage, router]);

  if (!status.phase) return null;

  const name = onArticlePage ? 'This article' : `“${status.title ?? 'Untitled article'}”`;
  const cms = status.cmsType === 'WORDPRESS' ? 'WordPress' : 'Strapi';
  const live = status.target.mode === 'live';
  const problem = status.phase === 'failed' || status.phase === 'not_sent' || gaveUp;

  let text: string;
  if (gaveUp) {
    text = `${name} is taking longer than usual to reach ${cms}.`;
  } else if (status.phase === 'sending') {
    text = live
      ? `${name} is signed and going live now…`
      : `${name} is signed and on its way to ${cms} as a draft…`;
  } else if (status.phase === 'sent') {
    text =
      status.target.mode === 'draft'
        ? `${name} is in ${cms} as a draft. Publish it there when you're ready.`
        : live
          ? `${name} is live.`
          : `${name} was sent to ${cms}.`;
  } else if (status.phase === 'failed') {
    text = `${name} is signed, but ${cms} didn't accept it. ${status.reason ?? ''}`;
  } else {
    text = `${name} is signed, but not sent. ${
      status.reason ?? "The background worker hasn't picked it up."
    }`;
  }

  return (
    <div
      role={problem ? 'alert' : 'status'}
      className={clsx(
        'flex flex-wrap items-center gap-x-3 gap-y-1.5 rounded-xl border px-3.5 py-2.5 text-[13px] leading-5 text-fg',
        problem ? 'border-danger bg-danger/8' : 'border-border-field bg-panel',
      )}
    >
      <span className="flex min-w-0 items-start gap-2.5">
        {sending ? <Spinner size={14} className="mt-[3px]" /> : null}
        {problem ? (
          <CrossMark size={10} color="var(--color-danger)" className="mt-[5px] shrink-0" />
        ) : null}
        <span className="min-w-0 break-words">{text}</span>
      </span>
      {status.phase === 'sent' && live && status.url ? (
        <a
          href={status.url}
          target="_blank"
          rel="noreferrer"
          className="font-semibold text-accent hover:underline"
        >
          View it
        </a>
      ) : null}
      {problem && !onArticlePage ? (
        <Link href={`/articles/${articleId}`} className="font-semibold text-accent hover:underline">
          Open it
        </Link>
      ) : null}
    </div>
  );
}
