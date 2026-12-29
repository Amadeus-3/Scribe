'use client';

import { startTransition, useActionState, useEffect, useId, useRef, useState } from 'react';
import type { CampaignIdeaDTO, IdeaOverlap } from '@scribe/core';
import { CrossMark, Spinner } from '@/components/brand';
import { Badge, Field, buttonClass, inputClass } from '@/components/ui';
import { FORMAT_LABELS } from '@/lib/format-labels';
import { submitKeepingInput } from '@/lib/submit-keeping-input';
import {
  createCampaignFromIdeaAction,
  dismissCampaignIdeaAction,
} from '@/server/campaign-idea-actions';

/** One line that grows, so a long title stays readable on a phone. */
const growingClass = 'field-sizing-content resize-none py-2.5';

export type ChannelOptions = Record<string, Array<{ id: string; label: string }>>;

const OVERLAP_LABELS: Record<IdeaOverlap['with'], string> = {
  taken: 'This keyword already has an article, so change the keyword or untick this',
  article: 'Close to an existing article',
  waiting: 'Close to a topic already waiting on the site',
  piece: 'Close to an existing piece',
};

/**
 * One suggested campaign, editable in place. Nothing exists until the person
 * presses Create, and only the ticked pieces are made.
 */
export function CampaignIdeaCard({
  idea,
  channels,
  showBrand,
}: {
  idea: CampaignIdeaDTO;
  channels: ChannelOptions;
  showBrand: boolean;
}) {
  const [created, create, creating] = useActionState(createCampaignFromIdeaAction, { ok: false });
  const [dismissed, dismiss, dismissing] = useActionState(dismissCampaignIdeaAction, {
    ok: false,
  });
  const formRef = useRef<HTMLFormElement>(null);
  const id = useId();
  // Either button removes this card, and what the person was looking at with it.
  // A new campaign must open at its top, where it reports any problem: a redirect
  // from an action keeps the scroll position. After "Not this one" the focus goes
  // to the heading, which says how many ideas are left.
  const leaving = useRef<'created' | 'dismissed' | null>(null);
  useEffect(() => {
    leaving.current = creating ? 'created' : dismissing ? 'dismissed' : null;
  }, [creating, dismissing]);
  useEffect(
    () => () => {
      if (leaving.current === 'created') window.scrollTo(0, 0);
      if (leaving.current === 'dismissed') {
        (
          document.getElementById('ideas-heading') ?? document.getElementById('idea-brand')
        )?.focus();
      }
    },
    [],
  );
  const busy = creating || dismissing;
  const error = created.error ?? dismissed.error;
  const hasArticle = idea.pieces.some(({ kind }) => kind === 'ARTICLE');

  return (
    <form
      ref={formRef}
      onSubmit={submitKeepingInput(create)}
      aria-label={`Campaign idea: ${idea.title}`}
      className="studio-card grid min-w-0 gap-5 p-5 xl:grid-cols-[minmax(0,2fr)_minmax(0,3fr)] xl:gap-8"
    >
      <input type="hidden" name="suggestionId" value={idea.id} />
      <input type="hidden" name="language" value={idea.language} />
      <input type="hidden" name="goal" value={idea.goal} />
      <input type="hidden" name="why" value={idea.why} />
      <input type="hidden" name="idea" value={idea.idea} />
      <input type="hidden" name="pieceCount" value={idea.pieces.length} />

      <div className="grid content-start gap-4">
        <div className="flex flex-wrap gap-2">
          {showBrand ? <Badge tone="pill">{idea.brandName}</Badge> : null}
          {idea.goal ? <Badge tone="muted">{`Goal: ${idea.goal}`}</Badge> : null}
        </div>
        <Field label="Campaign title" name={`${id}-title`}>
          <textarea
            id={`${id}-title`}
            name="title"
            rows={1}
            required
            maxLength={200}
            defaultValue={idea.title}
            className={`${inputClass} ${growingClass} text-base font-semibold`}
          />
        </Field>
        {idea.idea ? <p className="text-sm leading-6 text-fg">{idea.idea}</p> : null}
        {idea.why ? (
          <p className="text-sm leading-6 text-fg-soft">
            <span className="font-semibold text-fg">Why: </span>
            {idea.why}
          </p>
        ) : null}
        {idea.request ? (
          <p className="text-xs leading-5 text-muted">You asked for: {idea.request}</p>
        ) : null}
      </div>

      <fieldset className="min-w-0">
        <legend className="mb-1 text-[13px] font-semibold text-fg">Pieces to make</legend>
        <ul className="divide-y divide-border">
          {idea.pieces.map((piece, index) => (
            <PieceRow
              key={index}
              name={`pieces.${index}`}
              position={index + 1}
              piece={piece}
              channels={channels[piece.kind] ?? []}
            />
          ))}
        </ul>
      </fieldset>

      <div className="flex flex-wrap items-center gap-3 border-t border-border pt-4 xl:col-span-2">
        {hasArticle && idea.sites.length > 1 ? (
          <Field label="Articles go to" name={`${id}-site`} className="w-full sm:w-64">
            <select id={`${id}-site`} name="siteId" className={inputClass}>
              {idea.sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
          </Field>
        ) : null}
        <button type="submit" disabled={busy} aria-busy={creating} className={buttonClass()}>
          {creating ? <Spinner size={14} /> : null}
          <span>{creating ? 'Creating…' : 'Create this campaign'}</span>
        </button>
        <button
          type="button"
          disabled={busy}
          aria-busy={dismissing}
          onClick={() => {
            const form = formRef.current;
            if (form) startTransition(() => dismiss(new FormData(form)));
          }}
          className={buttonClass({ variant: 'secondary' })}
        >
          {dismissing ? 'Removing…' : 'Not this one'}
        </button>
        {error ? (
          <span
            role="alert"
            className="inline-flex items-start gap-2 rounded-xl border border-danger bg-danger/8 px-3 py-2 text-[13px] leading-5 text-fg"
          >
            <CrossMark size={10} color="var(--color-danger)" className="mt-1.5" />
            <span>{error}</span>
          </span>
        ) : (
          <span className="text-xs leading-5 text-muted">
            Writing starts right away. Every piece then waits for your approval.
          </span>
        )}
      </div>
    </form>
  );
}

/**
 * One piece: what it is at a glance, the rest behind "Change". The glance shows
 * the edited values, so a closed row never hides what will really be made.
 */
function PieceRow({
  name,
  position,
  piece,
  channels,
}: {
  name: string;
  position: number;
  piece: CampaignIdeaDTO['pieces'][number];
  channels: ChannelOptions[string];
}) {
  const id = useId();
  const [angle, setAngle] = useState(piece.angle);
  const [phrase, setPhrase] = useState(piece.searchPhrase ?? '');
  const [chosen, setChosen] = useState<readonly string[]>(piece.channels);
  const isArticle = piece.kind === 'ARTICLE';
  const label = FORMAT_LABELS[piece.kind];
  const goesTo = channels.filter((channel) => chosen.includes(channel.id));

  return (
    <li className="group/piece grid gap-2 py-3">
      <input type="hidden" name={`${name}.kind`} value={piece.kind} />
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1 sm:flex-nowrap">
        <label className="flex min-h-11 shrink-0 items-center gap-2.5 text-[13px] font-semibold text-fg sm:w-28">
          <input
            type="checkbox"
            name={`${name}.keep`}
            defaultChecked
            aria-label={`Make this ${label.toLowerCase()}: ${piece.title}`}
            className="size-5"
          />
          {label}
        </label>
        <textarea
          name={`${name}.title`}
          rows={1}
          aria-label={`Title of piece ${position}, ${label.toLowerCase()}`}
          required
          maxLength={200}
          defaultValue={piece.title}
          className={`${inputClass} ${growingClass} group-has-[input[name$='.keep']:not(:checked)]/piece:text-muted`}
        />
      </div>
      {piece.overlap ? (
        <p className="text-xs leading-5 text-warn sm:pl-31">
          {OVERLAP_LABELS[piece.overlap.with]}: “{piece.overlap.title}”
        </p>
      ) : null}
      <details className="group/more sm:pl-31">
        <summary className="grid cursor-pointer list-none gap-1 text-[13px] leading-5 text-fg-soft [&::-webkit-details-marker]:hidden">
          {angle.trim() ? <span>{angle}</span> : null}
          <span className="text-xs text-muted">
            {isArticle
              ? `Keyword: ${phrase.trim() || 'the title'}`
              : goesTo.map((channel) => channel.label).join(', ') || 'No channel yet'}
          </span>
          <span className="py-1 font-semibold text-accent underline underline-offset-2">
            <span className="group-open/more:hidden">Change</span>
            <span className="hidden group-open/more:inline">Close</span>
            <span className="sr-only"> what “{piece.title}” says and where it goes</span>
          </span>
        </summary>
        <div className="grid gap-3 pt-3">
          <Field label="What it should say" name={`${id}-angle`}>
            <textarea
              id={`${id}-angle`}
              name={`${name}.angle`}
              rows={3}
              maxLength={1000}
              value={angle}
              onChange={(event) => setAngle(event.target.value)}
              className={inputClass}
            />
          </Field>
          {isArticle ? (
            <Field
              label="Keyword or topic"
              name={`${id}-phrase`}
              hint="What people type into a search engine."
            >
              <input
                id={`${id}-phrase`}
                name={`${name}.searchPhrase`}
                maxLength={200}
                value={phrase}
                onChange={(event) => setPhrase(event.target.value)}
                className={inputClass}
              />
            </Field>
          ) : (
            <fieldset className="grid gap-1">
              <legend className="mb-1 text-[13px] font-semibold">Channels</legend>
              {channels.map((channel) => (
                <label
                  key={channel.id}
                  className="flex min-h-9 items-center gap-2.5 text-sm text-fg-soft"
                >
                  <input
                    type="checkbox"
                    name={`${name}.channels`}
                    value={channel.id}
                    checked={chosen.includes(channel.id)}
                    onChange={({ target }) =>
                      setChosen((before) =>
                        target.checked
                          ? [...before, channel.id]
                          : before.filter((other) => other !== channel.id),
                      )
                    }
                  />
                  {channel.label}
                </label>
              ))}
            </fieldset>
          )}
        </div>
      </details>
    </li>
  );
}
