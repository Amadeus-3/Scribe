'use client';

import { useActionState, useEffect, useRef, type ReactNode } from 'react';
import type { FormState } from '@/server/form-state';
import { buttonClass, type ButtonVariant } from '@/components/ui';
import { CrossMark, Spinner } from '@/components/brand';
import { submitKeepingInput } from '@/lib/submit-keeping-input';

const initial: FormState = { ok: false };

/**
 * Generic form bound to a server action via useActionState. Fields are passed
 * as (server-rendered) children; this renders the submit button + inline
 * error/success. Server-side authorize()/Zod errors surface as `state.error`.
 *
 * The fields are cleared only after a success. Left to itself React clears them
 * after an error as well, and people have to type everything again.
 */
export function ActionForm({
  action,
  children,
  submitLabel = 'Save',
  pendingLabel = 'Working…',
  submitVariant = 'primary',
  formId,
  hideSubmit = false,
  className,
}: {
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
  children: ReactNode;
  submitLabel?: string;
  pendingLabel?: string;
  submitVariant?: ButtonVariant;
  formId?: string;
  hideSubmit?: boolean;
  className?: string;
}) {
  const [state, formAction, pending] = useActionState(action, initial);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok) formRef.current?.reset();
  }, [state]);
  return (
    <form
      ref={formRef}
      id={formId}
      action={formAction}
      onSubmit={submitKeepingInput(formAction)}
      className={className}
    >
      <div className="grid gap-3.5">{children}</div>
      {!hideSubmit || state.error || (state.ok && state.message) ? (
        <div className="mt-4 flex flex-wrap items-center gap-3">
          {!hideSubmit ? (
            <button
              type="submit"
              disabled={pending}
              aria-busy={pending}
              className={buttonClass({ variant: submitVariant })}
            >
              {pending ? <Spinner size={14} /> : null}
              <span>{pending ? pendingLabel : submitLabel}</span>
            </button>
          ) : null}
          {state.error ? (
            <span
              role="alert"
              className="inline-flex items-start gap-2 rounded-xl border border-danger bg-danger/8 px-3 py-2 text-[13px] leading-5 text-fg"
            >
              <CrossMark size={10} color="var(--color-danger)" className="mt-1.5" />
              <span>{state.error}</span>
            </span>
          ) : null}
          {state.ok && state.message ? (
            <span
              role="status"
              className="inline-flex items-center gap-2 rounded-xl border border-border-field px-3 py-2 text-[13px] leading-5 text-fg"
            >
              <svg
                width="14"
                height="14"
                viewBox="0 0 24 24"
                fill="none"
                stroke="var(--color-ok)"
                strokeWidth="3"
                aria-hidden="true"
                className="shrink-0"
              >
                <path d="M5 12l5 5 9-10" />
              </svg>
              <span>{state.message}</span>
            </span>
          ) : null}
        </div>
      ) : null}
      {state.ok && state.detail ? (
        <code className="mt-2.5 block select-all break-all rounded-xl border border-border bg-panel-2 px-3 py-2 font-mono text-xs text-fg">
          {state.detail}
        </code>
      ) : null}
    </form>
  );
}
