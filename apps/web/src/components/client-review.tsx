'use client';

import { useActionState, useEffect, useState } from 'react';
import clsx from 'clsx';
import type { ClientPiece, ClientShareView } from '@scribe/core';
import type { FormState } from '@/server/form-state';
import { submitClientFeedbackAction } from '@/server/client-link-actions';
import { ArticleReader } from '@/components/article-reader';
import { StudioIcon } from '@/components/studio-icons';
import { Badge, Field, buttonClass, inputClass } from '@/components/ui';
import { longDay } from '@/lib/calendar-days';
import { clientReviewStatus } from '@/lib/client-review-status';
import { FORMAT_LABELS } from '@/lib/format-labels';
import { submitKeepingInput } from '@/lib/submit-keeping-input';

const NAME_KEY = 'client-review-name';

/** Everything a client sees: the pieces, and one answer for each. */
export function ClientReview({ token, share }: { token: string; share: ClientShareView }) {
  const [name, setName] = useState('');
  const [nameMissing, setNameMissing] = useState(false);
  useEffect(() => {
    try {
      setName(localStorage.getItem(NAME_KEY) ?? '');
    } catch {
      // Storage can be blocked; they just type their name again.
    }
  }, []);
  const changeName = (value: string) => {
    setName(value);
    setNameMissing(false);
    try {
      localStorage.setItem(NAME_KEY, value);
    } catch {
      // See above.
    }
  };

  return (
    <div className="space-y-6 sm:space-y-8">
      <header>
        <p className="studio-label">{share.brandName}</p>
        <h1 className="mt-3 text-[clamp(34px,7vw,56px)] font-semibold leading-[1.05] tracking-[-0.055em]">
          {share.title}
        </h1>
        <p className="mt-4 max-w-[56ch] text-base leading-7 text-muted">
          Look through each piece, then approve it or tell us what to change. You can change your
          answer later.
        </p>
      </header>

      <section
        aria-label="Your review"
        className="studio-surface grid gap-5 border border-border bg-panel p-5 sm:grid-cols-[minmax(0,1fr)_240px] sm:gap-8 sm:p-6"
      >
        <div className="grid content-center gap-3">
          <p role="status" className="text-[17px] font-semibold leading-6 tracking-[-0.02em]">
            {clientReviewStatus(share.pieces)}
          </p>
          <div aria-hidden="true" className="flex gap-1">
            {share.pieces.map((piece) => (
              <span
                key={piece.itemId}
                className={clsx('h-1.5 min-w-0 flex-1 rounded-full', progressColor(piece))}
              />
            ))}
          </div>
        </div>
        <Field
          label="Your name"
          name="client-name"
          {...(nameMissing
            ? {
                hint: 'Please enter your name, then send your answer again.',
                hintTone: 'danger' as const,
              }
            : {})}
        >
          <input
            id="client-name"
            value={name}
            maxLength={80}
            autoComplete="name"
            onChange={(event) => changeName(event.target.value)}
            className={inputClass}
          />
        </Field>
      </section>

      <ol className="space-y-6 sm:space-y-8">
        {share.pieces.map((piece) => (
          <li key={piece.itemId}>
            <Piece
              token={token}
              piece={piece}
              clientName={name}
              onNameMissing={() => {
                setNameMissing(true);
                document.getElementById('client-name')?.focus();
              }}
            />
          </li>
        ))}
      </ol>
    </div>
  );
}

function progressColor({ answer }: ClientPiece): string {
  if (!answer) return 'bg-panel-3';
  return answer.decision === 'APPROVED' ? 'bg-ok' : 'bg-warn';
}

function Piece({
  token,
  piece,
  clientName,
  onNameMissing,
}: {
  token: string;
  piece: ClientPiece;
  clientName: string;
  onNameMissing: () => void;
}) {
  const { content } = piece;
  return (
    <article className="studio-surface overflow-hidden border border-border bg-panel">
      <div className="space-y-3 p-5 sm:p-6">
        <div className="flex flex-wrap items-center gap-2">
          <Badge>{FORMAT_LABELS[piece.format]}</Badge>
          {piece.date ? <Badge tone="muted">{longDay(piece.date)}</Badge> : null}
        </div>
        <h2 className="text-[clamp(21px,3.4vw,26px)] font-semibold leading-tight tracking-[-0.035em]">
          {piece.title}
        </h2>
      </div>

      {content === null ? (
        <p className="border-t border-border p-5 text-[15px] text-muted sm:p-6">
          We are updating this one. The new version will appear here.
        </p>
      ) : (
        <>
          {content.type === 'asset' ? (
            <SocialPiece token={token} title={piece.title} content={content} />
          ) : (
            <details className="group px-5 pb-5 sm:px-6 sm:pb-6">
              <summary className={buttonClass({ variant: 'secondary' })}>
                <span className="group-open:hidden">Read the article</span>
                <span className="hidden group-open:inline">Close the article</span>
              </summary>
              <div className="mt-6 border-t border-border pt-7">
                <ArticleReader
                  title={piece.title}
                  metaDescription={content.metaDescription ?? ''}
                  details={[]}
                  heroImageSrc={
                    content.hasImage
                      ? `/api/client/${token}/articles/${content.articleId}/image`
                      : null
                  }
                  markdown={content.markdown}
                />
              </div>
            </details>
          )}
          {/* A new version starts with a clean form. */}
          <Answer
            key={piece.version}
            token={token}
            piece={piece}
            clientName={clientName}
            onNameMissing={onNameMissing}
          />
        </>
      )}
    </article>
  );
}

function SocialPiece({
  token,
  title,
  content,
}: {
  token: string;
  title: string;
  content: Extract<ClientPiece['content'], { type: 'asset' }>;
}) {
  const media = (id: string) => `/api/client/${token}/media/${id}`;
  const { video, images } = content;
  return (
    <div>
      <div className="space-y-5 border-y border-border bg-panel-2 px-4 py-5 sm:p-6">
        {video ? (
          <video
            controls
            playsInline
            preload="metadata"
            poster={video.posterId ? media(video.posterId) : undefined}
            aria-label={title}
            className="mx-auto max-h-[560px] max-w-full rounded-2xl border border-border"
          >
            <source src={media(video.mediaFileId)} type="video/mp4" />
            {video.captionsId ? (
              <track
                kind="captions"
                src={media(video.captionsId)}
                srcLang={content.language}
                label="Captions"
              />
            ) : null}
          </video>
        ) : null}
        {images.length > 0 ? (
          <ul
            tabIndex={images.length > 1 ? 0 : undefined}
            aria-label={images.length > 1 ? `${images.length} images, scroll sideways` : 'Image'}
            className="flex snap-x gap-3 overflow-x-auto pb-2 focus-visible:outline-2 focus-visible:outline-accent"
          >
            {images.map((id, index) => (
              <li
                key={id}
                // Never wider than a phone, with the edge of the next one in sight.
                className={images.length > 1 ? 'max-w-[92%] shrink-0 snap-start' : 'mx-auto'}
              >
                <img
                  src={media(id)}
                  alt={
                    images.length > 1 ? `${title}, image ${index + 1} of ${images.length}` : title
                  }
                  className="h-auto max-h-[480px] w-auto max-w-full rounded-2xl border border-border"
                />
              </li>
            ))}
          </ul>
        ) : null}
      </div>
      {content.copy.length > 0 ? (
        <div className="space-y-6 p-5 sm:p-6">
          {content.copy.map((entry) => (
            <section key={entry.channel} dir="auto" className="space-y-2">
              <h3 className="studio-label">{entry.channel}</h3>
              {entry.title ? <p className="text-base font-semibold">{entry.title}</p> : null}
              <p className="whitespace-pre-wrap break-words text-base leading-7 text-fg-soft">
                {entry.caption}
              </p>
              {entry.hashtags.length > 0 ? (
                <p className="break-words text-sm text-accent">{entry.hashtags.join(' ')}</p>
              ) : null}
            </section>
          ))}
        </div>
      ) : null}
    </div>
  );
}

function Answer({
  token,
  piece,
  clientName,
  onNameMissing,
}: {
  token: string;
  piece: ClientPiece;
  clientName: string;
  onNameMissing: () => void;
}) {
  const [state, action, pending] = useActionState(submitClientFeedbackAction.bind(null, token), {
    ok: false,
  } as FormState);
  const [asking, setAsking] = useState(false);
  const [editing, setEditing] = useState(false);
  useEffect(() => {
    if (state.ok) {
      setAsking(false);
      setEditing(false);
    }
  }, [state]);

  const { answer } = piece;
  return (
    <div className="border-t border-border bg-bg p-5 sm:px-6">
      {answer && !editing ? (
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div role="status" className="min-w-0 text-sm">
            <p
              className={clsx(
                'flex items-center gap-2 text-[15px] font-semibold',
                answer.decision === 'APPROVED' && 'text-ok',
              )}
            >
              {answer.decision === 'APPROVED' ? <StudioIcon name="approved" /> : null}
              {answer.decision === 'APPROVED'
                ? `Approved by ${answer.clientName}`
                : `Changes asked by ${answer.clientName}`}
            </p>
            {answer.comment ? (
              <p dir="auto" className="mt-1 whitespace-pre-wrap break-words text-muted">
                {answer.comment}
              </p>
            ) : null}
          </div>
          <button
            type="button"
            onClick={() => setEditing(true)}
            className={buttonClass({
              variant: 'ghost',
              size: 'sm',
              className: 'max-sm:-ml-3.5',
            })}
          >
            Change answer
          </button>
        </div>
      ) : (
        <form
          onSubmit={(event) => {
            if (!clientName.trim()) {
              event.preventDefault();
              onNameMissing();
              return;
            }
            submitKeepingInput(action)(event);
          }}
          className="space-y-3"
        >
          <input type="hidden" name="itemId" value={piece.itemId} />
          <input type="hidden" name="version" value={piece.version} />
          <input type="hidden" name="clientName" value={clientName} />
          {asking ? (
            <Field label="What should we change?" name={`comment-${piece.itemId}`}>
              <textarea
                id={`comment-${piece.itemId}`}
                name="comment"
                rows={3}
                maxLength={2000}
                autoFocus
                className={inputClass}
              />
            </Field>
          ) : null}
          <div className="flex flex-wrap gap-2.5 max-sm:[&>button]:flex-1">
            {asking ? (
              <>
                <button
                  type="submit"
                  name="decision"
                  value="CHANGES_REQUESTED"
                  disabled={pending}
                  className={buttonClass()}
                >
                  {pending ? 'Sending…' : 'Send'}
                </button>
                <button
                  type="button"
                  onClick={() => setAsking(false)}
                  className={buttonClass({ variant: 'ghost' })}
                >
                  Cancel
                </button>
              </>
            ) : (
              <>
                <button
                  type="submit"
                  name="decision"
                  value="APPROVED"
                  disabled={pending}
                  className={buttonClass()}
                >
                  {pending ? 'Sending…' : 'Approve'}
                </button>
                <button
                  type="button"
                  onClick={() => setAsking(true)}
                  className={buttonClass({ variant: 'secondary' })}
                >
                  Ask for changes
                </button>
              </>
            )}
          </div>
          {state.error ? (
            <p role="alert" className="text-sm text-danger">
              {state.error}
            </p>
          ) : null}
        </form>
      )}
    </div>
  );
}
