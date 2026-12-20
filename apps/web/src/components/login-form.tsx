'use client';

import { useActionState, type ReactNode } from 'react';
import type { FormState } from '@/server/form-state';
import { loginAction, resendVerificationAction } from '@/server/auth-actions';
import { ActionForm } from '@/components/action-form';
import { buttonClass } from '@/components/ui';
import { CrossMark, Spinner } from '@/components/brand';
import { submitKeepingInput } from '@/lib/submit-keeping-input';

const initial: FormState = { ok: false };

/**
 * The password sign-in form. Like ActionForm, but it reads the result itself:
 * when the password matched an address that is still unconfirmed, it offers a
 * fresh confirmation link for the address just typed. That second form sits
 * beside this one, never inside it (forms cannot nest).
 */
export function LoginForm({ children }: { children: ReactNode }) {
  const [state, formAction, pending] = useActionState(loginAction, initial);
  return (
    <>
      <form action={formAction} onSubmit={submitKeepingInput(formAction)}>
        <div className="grid gap-3.5">{children}</div>
        <div className="mt-4 flex flex-wrap items-center gap-3">
          <button
            type="submit"
            disabled={pending}
            aria-busy={pending}
            className={buttonClass({ variant: 'primary' })}
          >
            {pending ? <Spinner size={14} /> : null}
            <span>{pending ? 'Signing in…' : 'Sign in'}</span>
          </button>
          {state.error ? (
            <span
              role="alert"
              className="inline-flex items-start gap-2 rounded-[4px] border border-danger bg-danger/8 px-3 py-2 text-[13px] leading-5 text-fg"
            >
              <CrossMark size={10} color="#FF6B57" className="mt-1.5" />
              <span>{state.error}</span>
            </span>
          ) : null}
        </div>
      </form>
      {state.unconfirmedEmail ? (
        <ActionForm
          key={state.unconfirmedEmail}
          action={resendVerificationAction}
          submitLabel="Send a new link"
          pendingLabel="Sending…"
          submitVariant="secondary"
        >
          <input type="hidden" name="email" value={state.unconfirmedEmail} />
        </ActionForm>
      ) : null}
    </>
  );
}
