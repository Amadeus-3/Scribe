'use client';

import { useActionState, type ReactNode } from 'react';
import type { FormState } from '@/server/form-state';
import { buttonClass, type ButtonVariant } from '@/components/ui';
import { CrossMark, Spinner } from '@/components/brand';

const initial: FormState = { ok: false };

/**
 * Compact sibling of ActionForm for table rows: controls and the submit button
 * sit on one line, feedback appears underneath. Same server-action contract.
 */
export function InlineActionForm({
  action,
  children,
  submitLabel,
  submitVariant = 'secondary',
}: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  children?: ReactNode;
  submitLabel: string;
  submitVariant?: ButtonVariant;
}) {
  const [state, formAction, pending] = useActionState(action, initial);
  return (
    <form action={formAction} className="inline-grid gap-1.5">
      <div className="flex flex-wrap items-center gap-2">
        {children}
        <button
          type="submit"
          disabled={pending}
          aria-busy={pending}
          className={buttonClass({ variant: submitVariant, size: 'sm' })}
        >
          {pending ? <Spinner size={13} /> : null}
          <span>{pending ? 'Working…' : submitLabel}</span>
        </button>
      </div>
      {state.error ? (
        <span
          role="alert"
          className="inline-flex items-center gap-1.5 text-xs text-danger"
        >
          <CrossMark size={9} color="#FF6B57" />
          <span>{state.error}</span>
        </span>
      ) : null}
      {state.ok && state.message ? (
        <span role="status" className="inline-flex items-center gap-1.5 text-xs text-accent">
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="#7CC8F0"
            strokeWidth="3"
            aria-hidden="true"
            className="shrink-0"
          >
            <path d="M5 12l5 5 9-10" />
          </svg>
          <span>{state.message}</span>
        </span>
      ) : null}
      {state.ok && state.detail ? (
        <code className="block max-w-md select-all break-all rounded-[4px] border border-border bg-panel-2 px-2.5 py-1.5 font-mono text-xs text-fg">
          {state.detail}
        </code>
      ) : null}
    </form>
  );
}
