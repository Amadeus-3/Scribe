'use client';

import { useActionState } from 'react';
import { buttonClass } from '@/components/ui';
import { CrossMark, Spinner } from '@/components/brand';
import type { FormState } from '@/server/actions';

/**
 * Compact inline "Generate" button for a queued keyword row. The worker does the
 * writing, so this only starts it, and says why when it cannot (e.g. "An article
 * already exists for this keyword.").
 */
export function GenerateKeywordButton({
  action,
  siteId,
  keywordId,
}: {
  action: (prev: FormState, formData: FormData) => Promise<FormState>;
  siteId: string;
  keywordId: string;
}) {
  const [state, formAction, pending] = useActionState(action, { ok: false });
  return (
    <form action={formAction} className="flex flex-wrap items-center gap-2">
      <input type="hidden" name="siteId" value={siteId} />
      <input type="hidden" name="keywordId" value={keywordId} />
      <button
        type="submit"
        disabled={pending}
        aria-busy={pending}
        className={buttonClass({ variant: 'secondary', size: 'sm' })}
      >
        {pending ? <Spinner size={13} /> : null}
        <span>{pending ? 'Starting…' : 'Generate'}</span>
      </button>
      {!state.ok && state.error ? (
        <span
          role="alert"
          className="inline-flex max-w-[32ch] items-start gap-1.5 text-xs leading-4 text-danger"
        >
          <CrossMark size={9} color="var(--color-danger)" />
          <span>{state.error}</span>
        </span>
      ) : null}
    </form>
  );
}
