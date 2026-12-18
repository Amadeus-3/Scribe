'use client';

import { startTransition, useActionState, useEffect, useState } from 'react';
import type { PublishTarget } from '@scribe/core';
import type { FormState } from '@/server/form-state';
import { buttonClass } from '@/components/ui';
import { CaretIndicator, CrossMark, Spinner } from '@/components/brand';

const initial: FormState = { ok: false };

/**
 * The single Signal Lime cut-corner action on the Review Editor.
 *
 * Opens a Board 05 confirmation that states what approving really does on this
 * site (go live, or save a CMS draft), then submits the editor's current
 * contents with the approval: what is on screen is what gets signed.
 */
export function ApproveConfirmButton({
  articleId,
  editorFormId,
  version,
  target,
  cmsLabel,
  siteLabel,
  openFlagsCount,
  canPublish,
  action,
}: {
  articleId: string;
  /** Form holding the title, body, etc. Its contents are saved and signed. */
  editorFormId: string;
  version: number;
  target: PublishTarget;
  cmsLabel: string;
  siteLabel: string;
  openFlagsCount: number;
  canPublish: boolean;
  action: (prev: FormState, fd: FormData) => Promise<FormState>;
}) {
  const [open, setOpen] = useState(false);
  const [hasEdits, setHasEdits] = useState(false);
  const [state, formAction, pending] = useActionState(action, initial);

  useEffect(() => {
    if (!open) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !pending) setOpen(false);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [open, pending]);

  useEffect(() => {
    if (state.ok) {
      setOpen(false);
    }
  }, [state]);

  const openDialog = () => {
    // Only words the summary; the server compares the contents itself.
    setHasEdits(document.getElementById('editor-dirty-dot')?.dataset.dirty === 'true');
    setOpen(true);
  };

  const approve = () => {
    const form = document.getElementById(editorFormId);
    const data = form instanceof HTMLFormElement ? new FormData(form) : new FormData();
    data.set('id', articleId);
    data.set('expectedMode', target.mode);
    startTransition(() => formAction(data));
  };

  const goesLive = canPublish && target.mode === 'live';
  const goesToDraft = canPublish && target.mode === 'draft';
  const shortLabel = goesLive ? 'Approve, go live' : 'Approve';
  const fullLabel = goesLive
    ? 'Approve and publish live'
    : goesToDraft
      ? `Approve and send to ${cmsLabel} as draft`
      : 'Approve';

  return (
    <>
      <button type="button" onClick={openDialog} className={buttonClass({ variant: 'approve' })}>
        <CaretIndicator size={14} color="#0D0F14" strokeWidth={9} />
        <span className="sm:hidden">{shortLabel}</span>
        <span className="hidden sm:inline">{fullLabel}</span>
      </button>

      {open ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-bg/80 p-4"
          onClick={() => {
            if (!pending) setOpen(false);
          }}
        >
          <section
            role="dialog"
            aria-modal="true"
            aria-labelledby="approve-dlg-title"
            className="grid w-full max-w-[440px] gap-4 rounded-[6px] border border-border-field bg-panel-2 p-6 shadow-[0_24px_64px_rgba(0,0,0,0.5)]"
            onClick={(e) => e.stopPropagation()}
          >
            <h2
              id="approve-dlg-title"
              className="text-xl font-extrabold tracking-[-0.02em] text-fg"
            >
              {goesLive
                ? 'Approve and publish live?'
                : goesToDraft
                  ? `Approve and send to ${cmsLabel} as a draft?`
                  : 'Approve this draft?'}
            </h2>

            <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2 text-[13px]">
              <dt className="text-muted">Signing</dt>
              <dd className="text-fg">
                <span className="font-mono">v{version}</span>
                {hasEdits ? ' plus your unsaved edits' : ''}
              </dd>

              <dt className="text-muted">Result</dt>
              <dd className={goesLive ? 'font-semibold text-warn' : 'text-fg'}>
                {goesLive
                  ? `Public on ${siteLabel} right away`
                  : goesToDraft
                    ? `A draft in ${cmsLabel}, not public yet`
                    : target.blocker
                      ? `Not sent. ${target.blocker}`
                      : 'Not sent yet. An admin sends it to the CMS.'}
              </dd>

              {openFlagsCount > 0 ? (
                <>
                  <dt className="text-warn">Still open</dt>
                  <dd className="text-warn">
                    {openFlagsCount} SEO {openFlagsCount === 1 ? 'flag' : 'flags'}
                  </dd>
                </>
              ) : null}
            </dl>

            {state.error ? (
              <div
                role="alert"
                className="flex items-start gap-2 rounded-[4px] border border-danger bg-danger/10 px-3 py-2 text-xs text-fg"
              >
                <CrossMark size={10} color="#FF6B57" className="mt-1" />
                <span>{state.error}</span>
              </div>
            ) : null}

            <div className="flex flex-wrap justify-end gap-2.5">
              <button
                type="button"
                disabled={pending}
                onClick={() => setOpen(false)}
                className={buttonClass({ variant: 'secondary', className: 'bg-transparent' })}
              >
                Go back
              </button>
              <button
                type="button"
                disabled={pending}
                aria-busy={pending}
                onClick={approve}
                className={buttonClass({ variant: 'approve' })}
              >
                {pending ? <Spinner size={14} /> : null}
                <span>
                  {pending
                    ? 'Approving…'
                    : goesLive
                      ? 'Publish live'
                      : goesToDraft
                        ? 'Send as draft'
                        : 'Approve'}
                </span>
              </button>
            </div>
          </section>
        </div>
      ) : null}
    </>
  );
}
