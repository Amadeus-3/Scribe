'use client';

import { useActionState, useEffect } from 'react';
import { approveOAuthAction, denyOAuthAction, type OAuthConsentState } from '@/server/actions';
import { buttonClass } from '@/components/ui';
import { CrossMark, Spinner } from '@/components/brand';

const initial: OAuthConsentState = { ok: false };
const LOCAL_HTTP_HOSTS = new Set(['localhost', '127.0.0.1', '[::1]']);

function isSafeClientRedirect(candidate: string): boolean {
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:') return true;
    return parsed.protocol === 'http:' && LOCAL_HTTP_HOSTS.has(parsed.hostname);
  } catch {
    return false;
  }
}

export function OAuthConsentForm({
  clientName,
  params,
}: {
  clientName: string;
  params: {
    response_type: 'code';
    client_id: string;
    redirect_uri: string;
    code_challenge: string;
    code_challenge_method: 'S256';
    state?: string;
    scope?: string;
  };
}) {
  const [approveState, approveFormAction, approvePending] = useActionState(
    approveOAuthAction,
    initial,
  );
  const [denyState, denyFormAction, denyPending] = useActionState(denyOAuthAction, initial);

  const redirectUrl = approveState.redirectUrl ?? denyState.redirectUrl;
  const error = approveState.error ?? denyState.error;
  const busy = approvePending || denyPending;

  useEffect(() => {
    if (redirectUrl && isSafeClientRedirect(redirectUrl)) {
      window.location.assign(redirectUrl);
    }
  }, [redirectUrl]);

  const hiddenFields = (
    <>
      <input type="hidden" name="response_type" value={params.response_type} />
      <input type="hidden" name="client_id" value={params.client_id} />
      <input type="hidden" name="redirect_uri" value={params.redirect_uri} />
      <input type="hidden" name="code_challenge" value={params.code_challenge} />
      <input type="hidden" name="code_challenge_method" value={params.code_challenge_method} />
      {params.state ? <input type="hidden" name="state" value={params.state} /> : null}
      {params.scope ? <input type="hidden" name="scope" value={params.scope} /> : null}
    </>
  );

  return (
    <div className="mt-5 grid gap-3">
      {error ? (
        <p
          role="alert"
          className="inline-flex items-start gap-2 rounded-xl border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg"
        >
          <CrossMark size={10} color="var(--color-danger)" className="mt-1" />
          <span>{error}</span>
        </p>
      ) : null}
      {redirectUrl ? (
        <p
          role="status"
          className="rounded-xl border border-border-field px-3 py-2 text-[13px] text-accent"
        >
          Returning you to {clientName}…
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2.5">
        <form action={denyFormAction}>
          {hiddenFields}
          <button
            type="submit"
            disabled={busy}
            aria-busy={denyPending}
            className={buttonClass({ variant: 'secondary' })}
          >
            {denyPending ? <Spinner size={14} /> : null}
            <span>{denyPending ? 'Declining…' : 'Deny'}</span>
          </button>
        </form>
        <form action={approveFormAction}>
          {hiddenFields}
          <button
            type="submit"
            disabled={busy}
            aria-busy={approvePending}
            className={buttonClass({ variant: 'primary' })}
          >
            {approvePending ? <Spinner size={14} /> : null}
            <span>{approvePending ? 'Authorizing…' : 'Allow access'}</span>
          </button>
        </form>
      </div>
    </div>
  );
}
