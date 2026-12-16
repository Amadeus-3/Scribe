'use client';

import { useActionState, useEffect, useOptimistic, useRef, useState, useTransition } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import type { CalendarEntry, CalendarFormat, CalendarStage } from '@scribe/core';
import type { FormState } from '@/server/form-state';
import {
  moveEntryAction,
  planEntryAction,
  removeIdeaAction,
  setPostedAction,
  startEntriesAction,
} from '@/server/calendar-actions';
import { LanguageOptions } from '@/components/language-options';
import { Badge, Field, buttonClass, inputClass } from '@/components/ui';
import { longDay, type CalendarDay } from '@/lib/calendar-days';
import { FORMAT_LABELS } from '@/lib/format-labels';
import { submitKeepingInput } from '@/lib/submit-keeping-input';

/** Colour is never the only signal: every entry also spells its stage out. */
const STAGES: Record<CalendarStage, { label: string; edge: string; text: string }> = {
  idea: { label: 'Idea', edge: 'border-l-ink-500 border-dashed', text: 'text-muted' },
  making: { label: 'In progress', edge: 'border-l-accent', text: 'text-accent' },
  review: { label: 'To review', edge: 'border-l-warn', text: 'text-warn' },
  approved: { label: 'Approved', edge: 'border-l-lime', text: 'text-lime' },
  posted: { label: 'Posted', edge: 'border-l-fog-500', text: 'text-caption' },
  failed: { label: 'Needs attention', edge: 'border-l-danger', text: 'text-danger' },
};

const CLIENT_LABELS = {
  APPROVED: 'Client approved',
  CHANGES_REQUESTED: 'Client wants changes',
} as const;

export interface PlanOptions {
  brands: Array<{ id: string; name: string; language: string }>;
  sites: Array<{ id: string; name: string; brandId: string }>;
  channels: Record<string, Array<{ id: string; label: string; preselected: boolean }>>;
}

interface Permissions {
  plan: boolean;
  move: boolean;
  startArticles: boolean;
}

const refOf = (entry: CalendarEntry) => ({ type: entry.type, id: entry.id });
const keyOf = (entry: CalendarEntry) => `${entry.type}:${entry.id}`;

export function CalendarBoard({
  days,
  today,
  entries: savedEntries,
  unscheduled: savedUnscheduled,
  week,
  showBrand,
  options,
  can,
}: {
  days: CalendarDay[];
  today: string;
  entries: CalendarEntry[];
  unscheduled: CalendarEntry[];
  week: boolean;
  showBrand: boolean;
  options: PlanOptions;
  can: Permissions;
}) {
  const [all, applyMove] = useOptimistic(
    [...savedEntries, ...savedUnscheduled],
    (current, move: { key: string; date: string | null }) =>
      current.map((entry) => (keyOf(entry) === move.key ? { ...entry, date: move.date } : entry)),
  );
  const [, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [planDate, setPlanDate] = useState<string | null>(null);
  const [dropTarget, setDropTarget] = useState<string | null>(null);

  const open = all.find((entry) => keyOf(entry) === openKey) ?? null;
  const tray = all.filter((entry) => entry.date === null);
  const ideas = all.filter(
    (entry) =>
      entry.date !== null &&
      entry.stage === 'idea' &&
      (entry.type === 'asset' || can.startArticles),
  );

  const run = (work: () => Promise<FormState>, done?: () => void) => {
    setError(null);
    setNotice(null);
    startTransition(async () => {
      const state = await work();
      if (!state.ok) {
        setError(state.error ?? 'Something went wrong. Please try again.');
        return;
      }
      if (state.message) setNotice(state.message);
      done?.();
    });
  };

  const move = (entry: CalendarEntry, date: string | null) => {
    if (entry.date === date) return;
    run(async () => {
      applyMove({ key: keyOf(entry), date });
      return moveEntryAction(refOf(entry), date);
    });
  };

  const dropProps = (target: string | null) => {
    if (!can.move) return {};
    const name = target ?? 'tray';
    return {
      onDragOver: (event: React.DragEvent) => {
        event.preventDefault();
        setDropTarget(name);
      },
      onDragLeave: () => setDropTarget((current) => (current === name ? null : current)),
      onDrop: (event: React.DragEvent) => {
        event.preventDefault();
        setDropTarget(null);
        const entry = all.find((e) => keyOf(e) === event.dataTransfer.getData('text/plain'));
        if (entry) move(entry, target);
      },
    };
  };

  const chip = (entry: CalendarEntry) => (
    <button
      key={keyOf(entry)}
      type="button"
      draggable={can.move}
      onDragStart={(event) => event.dataTransfer.setData('text/plain', keyOf(entry))}
      onClick={() => setOpenKey(keyOf(entry))}
      className={clsx(
        'w-full cursor-pointer rounded-[3px] border border-l-[3px] border-border bg-panel-2 px-2 py-1.5 text-left text-xs leading-4 text-fg hover:bg-panel-3',
        STAGES[entry.stage].edge,
      )}
    >
      <span className="flex flex-wrap items-center justify-between gap-x-2 whitespace-nowrap font-mono text-[10px]">
        <span className="text-muted">{FORMAT_LABELS[entry.format]}</span>
        <span className={STAGES[entry.stage].text}>{STAGES[entry.stage].label}</span>
      </span>
      <span className="mt-0.5 line-clamp-2 font-medium">{entry.title}</span>
      {entry.client ? (
        <span
          className={clsx(
            'mt-0.5 block',
            entry.client === 'APPROVED' ? 'text-accent' : 'text-warn',
          )}
        >
          {CLIENT_LABELS[entry.client]}
        </span>
      ) : null}
      {showBrand ? (
        <span className="mt-0.5 block truncate text-caption">{entry.brandName}</span>
      ) : null}
    </button>
  );

  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-center gap-3">
        {can.plan ? (
          <button
            type="button"
            className={buttonClass({ variant: 'primary', size: 'sm' })}
            onClick={() =>
              setPlanDate(
                days.some((day) => day.date === today)
                  ? today
                  : (days.find((d) => d.inMonth)?.date ?? today),
              )
            }
          >
            Add to calendar
          </button>
        ) : null}
        {can.move && ideas.length > 0 ? (
          <button
            type="button"
            className={buttonClass({ variant: 'secondary', size: 'sm' })}
            onClick={() => run(() => startEntriesAction(ideas.map(refOf)))}
          >
            Write all ideas shown ({ideas.length})
          </button>
        ) : null}
        <p role="status" className="text-xs text-accent">
          {notice}
        </p>
      </div>
      {error ? (
        <p
          role="alert"
          className="rounded-[4px] border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg"
        >
          {error}
        </p>
      ) : null}

      {/* Wide screens: the grid. */}
      <div className="hidden md:block">
        <div className="grid grid-cols-7 border-l border-t border-border" aria-hidden="true">
          {['Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat', 'Sun'].map((name) => (
            <div
              key={name}
              className="border-b border-r border-border px-2 py-1.5 font-mono text-[11px] text-muted"
            >
              {name}
            </div>
          ))}
        </div>
        <ol className="grid grid-cols-7 border-l border-border">
          {days.map((day) => (
            <li
              key={day.date}
              aria-label={longDay(day.date)}
              aria-current={day.date === today ? 'date' : undefined}
              {...dropProps(day.date)}
              className={clsx(
                'group min-w-0 space-y-1.5 border-b border-r border-border p-1.5',
                week ? 'min-h-80' : 'min-h-28',
                day.inMonth ? 'bg-panel' : 'bg-bg',
                dropTarget === day.date && 'outline-2 -outline-offset-2 outline-accent',
              )}
            >
              <div className="flex min-h-6 items-center justify-between">
                <span
                  className={clsx(
                    'font-mono text-[11px]',
                    day.date === today
                      ? 'rounded-[3px] bg-paper px-1.5 py-0.5 font-bold text-ink-950'
                      : day.inMonth
                        ? 'text-fg-soft'
                        : 'text-caption',
                  )}
                >
                  {Number(day.date.slice(8))}
                </span>
                {can.plan ? (
                  <button
                    type="button"
                    aria-label={`Add to ${longDay(day.date)}`}
                    onClick={() => setPlanDate(day.date)}
                    className="size-6 cursor-pointer rounded-[3px] text-muted opacity-0 hover:bg-panel-3 hover:text-fg focus-visible:opacity-100 group-hover:opacity-100"
                  >
                    +
                  </button>
                ) : null}
              </div>
              {all.filter((entry) => entry.date === day.date).map(chip)}
            </li>
          ))}
        </ol>
      </div>

      {/* Phones: the same days as a list, only those with something on them. */}
      <div className="space-y-4 md:hidden">
        {days
          .filter((day) => all.some((entry) => entry.date === day.date))
          .map((day) => (
            <section key={day.date} aria-label={longDay(day.date)} className="space-y-1.5">
              <h2 className="text-[13px] font-semibold text-fg">{longDay(day.date)}</h2>
              {all.filter((entry) => entry.date === day.date).map(chip)}
            </section>
          ))}
        {all.every((entry) => entry.date === null) ? (
          <p className="text-sm text-muted">Nothing planned here yet.</p>
        ) : null}
      </div>

      <section
        aria-label="Without a date"
        {...dropProps(null)}
        className={clsx(
          'rounded-[4px] border border-border bg-panel p-4',
          dropTarget === 'tray' && 'outline-2 -outline-offset-2 outline-accent',
        )}
      >
        <h2 className="text-sm font-semibold text-fg">Without a date ({tray.length})</h2>
        <p className="mt-0.5 text-xs text-muted">
          {can.move ? 'Drag these onto a day, or open one and pick a date.' : 'Not scheduled yet.'}
        </p>
        {tray.length > 0 ? (
          <div className="mt-3 grid gap-2 sm:grid-cols-2 lg:grid-cols-4">{tray.map(chip)}</div>
        ) : null}
      </section>

      <Dialog title={open?.title ?? ''} isOpen={open !== null} onClose={() => setOpenKey(null)}>
        {open ? (
          <EntryDetails
            key={openKey}
            entry={open}
            can={can}
            onMove={(date) => {
              move(open, date);
              setOpenKey(null);
            }}
            onStart={() =>
              run(
                () => startEntriesAction([refOf(open)]),
                () => setOpenKey(null),
              )
            }
            onRemove={() =>
              run(
                () => removeIdeaAction(refOf(open)),
                () => setOpenKey(null),
              )
            }
            onPosted={(posted) =>
              run(
                () => setPostedAction(open.id, posted),
                () => setOpenKey(null),
              )
            }
          />
        ) : null}
      </Dialog>

      <Dialog title="Add to calendar" isOpen={planDate !== null} onClose={() => setPlanDate(null)}>
        {planDate ? (
          <PlanForm
            key={planDate}
            date={planDate}
            options={options}
            onDone={() => setPlanDate(null)}
          />
        ) : null}
      </Dialog>
    </div>
  );
}

function Dialog({
  title,
  isOpen,
  onClose,
  children,
}: {
  title: string;
  isOpen: boolean;
  onClose: () => void;
  children: React.ReactNode;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    const dialog = ref.current;
    if (isOpen && dialog && !dialog.open) {
      dialog.showModal();
      // The browser focuses the first control, which is Close.
      dialog.querySelector<HTMLElement>('[data-first-field]')?.focus();
    }
    if (!isOpen && dialog?.open) dialog.close();
  }, [isOpen]);

  return (
    <dialog
      ref={ref}
      aria-label={title}
      onClose={onClose}
      onClick={(event) => {
        // The dialog itself is only hit when the click lands on the backdrop.
        if (event.target === ref.current) onClose();
      }}
      className="m-auto w-[min(480px,calc(100vw-2rem))] rounded-[4px] border border-border bg-panel p-0 text-fg backdrop:bg-ink-950/70"
    >
      <div className="space-y-4 p-5">
        <div className="flex items-start justify-between gap-3">
          <h2 className="text-base font-bold leading-6">{title}</h2>
          <button
            type="button"
            onClick={onClose}
            className={buttonClass({ variant: 'ghost', size: 'sm' })}
          >
            Close
          </button>
        </div>
        {children}
      </div>
    </dialog>
  );
}

function EntryDetails({
  entry,
  can,
  onMove,
  onStart,
  onRemove,
  onPosted,
}: {
  entry: CalendarEntry;
  can: Permissions;
  onMove: (date: string | null) => void;
  onStart: () => void;
  onRemove: () => void;
  onPosted: (posted: boolean) => void;
}) {
  const [date, setDate] = useState(entry.date ?? '');
  const isIdea = entry.stage === 'idea';
  const mayStart = can.move && (entry.type === 'asset' || can.startArticles);
  // A rejected or undrawable article is handled on its own page.
  const canRetry = entry.stage === 'failed' && (entry.type === 'asset' || entry.href === null);

  return (
    <>
      <div className="flex flex-wrap gap-1.5">
        <Badge>{FORMAT_LABELS[entry.format]}</Badge>
        <Badge tone="muted">{STAGES[entry.stage].label}</Badge>
        {entry.channels.map((channel) => (
          <Badge key={channel} tone="muted">
            {channel}
          </Badge>
        ))}
        <Badge tone="muted">{entry.brandName}</Badge>
        {entry.client ? (
          <Badge tone={entry.client === 'APPROVED' ? 'ok' : 'warn'}>
            {CLIENT_LABELS[entry.client]}
          </Badge>
        ) : null}
      </div>
      {entry.problem ? (
        <p className="rounded-[4px] border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg">
          {entry.problem}
        </p>
      ) : null}
      {entry.notes ? (
        <p className="whitespace-pre-wrap text-sm text-fg-soft">{entry.notes}</p>
      ) : null}

      {can.move ? (
        <form
          className="flex items-end gap-2"
          onSubmit={(event) => {
            event.preventDefault();
            onMove(date || null);
          }}
        >
          <Field label="Day" name="entry-date" className="flex-1">
            <input
              id="entry-date"
              type="date"
              value={date}
              onChange={(event) => setDate(event.target.value)}
              className={inputClass}
            />
          </Field>
          <button
            type="submit"
            disabled={(entry.date ?? '') === date}
            className={buttonClass({ variant: 'secondary' })}
          >
            {date ? 'Move' : 'Clear'}
          </button>
        </form>
      ) : null}

      <div className="flex flex-wrap gap-2 border-t border-border pt-4">
        {mayStart && (isIdea || canRetry) ? (
          <button type="button" onClick={onStart} className={buttonClass({ size: 'sm' })}>
            {isIdea ? 'Write it now' : 'Try again'}
          </button>
        ) : null}
        {entry.href && !isIdea ? (
          <Link
            href={entry.href}
            className={buttonClass({
              variant: entry.stage === 'review' ? 'primary' : 'secondary',
              size: 'sm',
            })}
          >
            {entry.stage === 'review' ? 'Review' : 'Open'}
          </Link>
        ) : null}
        {can.move && entry.type === 'asset' && entry.stage === 'approved' ? (
          <button
            type="button"
            onClick={() => onPosted(true)}
            className={buttonClass({ variant: 'secondary', size: 'sm' })}
          >
            Mark as posted
          </button>
        ) : null}
        {can.move && entry.type === 'asset' && entry.stage === 'posted' ? (
          <button
            type="button"
            onClick={() => onPosted(false)}
            className={buttonClass({ variant: 'secondary', size: 'sm' })}
          >
            Not posted yet
          </button>
        ) : null}
        {can.move && isIdea ? (
          <button
            type="button"
            onClick={onRemove}
            className={buttonClass({ variant: 'danger', size: 'sm' })}
          >
            Remove idea
          </button>
        ) : null}
      </div>
    </>
  );
}

function PlanForm({
  date,
  options,
  onDone,
}: {
  date: string;
  options: PlanOptions;
  onDone: () => void;
}) {
  const [state, action, pending] = useActionState(planEntryAction, { ok: false } as FormState);
  const [format, setFormat] = useState<CalendarFormat>('POST');
  const [brandId, setBrandId] = useState(options.brands[0]?.id ?? '');
  const sites = options.sites.filter((site) => site.brandId === brandId);
  const language = options.brands.find((brand) => brand.id === brandId)?.language ?? 'en';

  useEffect(() => {
    if (state.ok) onDone();
    // onDone is a new function on every render; only a new result matters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state]);

  return (
    <form onSubmit={submitKeepingInput(action)} className="grid gap-3.5">
      {options.brands.length > 1 ? (
        <Field label="Client" name="brandId">
          <select
            id="brandId"
            name="brandId"
            value={brandId}
            onChange={(event) => setBrandId(event.target.value)}
            className={inputClass}
          >
            {options.brands.map((brand) => (
              <option key={brand.id} value={brand.id}>
                {brand.name}
              </option>
            ))}
          </select>
        </Field>
      ) : (
        <input type="hidden" name="brandId" value={brandId} />
      )}
      <div className="grid grid-cols-2 gap-3">
        <Field label="Format" name="format">
          <select
            id="format"
            name="format"
            value={format}
            onChange={(event) => setFormat(event.target.value as CalendarFormat)}
            className={inputClass}
          >
            {Object.entries(FORMAT_LABELS).map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
        </Field>
        <Field label="Day" name="date">
          <input
            id="date"
            name="date"
            type="date"
            required
            defaultValue={date}
            className={inputClass}
          />
        </Field>
      </div>
      <Field label={format === 'ARTICLE' ? 'Keyword or topic' : 'Topic'} name="title">
        <input
          id="title"
          name="title"
          data-first-field
          required
          maxLength={200}
          placeholder={format === 'ARTICLE' ? 'how to start an emergency fund' : 'Winter offer'}
          className={inputClass}
        />
      </Field>

      {format === 'ARTICLE' ? (
        sites.length > 0 ? (
          <Field label="Site" name="siteId">
            <select id="siteId" name="siteId" className={inputClass}>
              {sites.map((site) => (
                <option key={site.id} value={site.id}>
                  {site.name}
                </option>
              ))}
            </select>
          </Field>
        ) : (
          <p className="text-xs text-warn">This client has no site yet. Add one under Sites.</p>
        )
      ) : (
        <>
          <fieldset key={format} className="grid gap-1.5">
            <legend className="mb-1.5 text-[13px] font-semibold">Channels</legend>
            {(options.channels[format] ?? []).map((channel) => (
              <label
                key={channel.id}
                className="flex min-h-7 items-center gap-2 text-sm text-fg-soft"
              >
                <input
                  type="checkbox"
                  name="formatProfiles"
                  value={channel.id}
                  defaultChecked={channel.preselected}
                />
                {channel.label}
              </label>
            ))}
          </fieldset>
          <Field label="What should it say? (optional)" name="notes">
            <textarea
              id="notes"
              name="notes"
              rows={3}
              maxLength={2000}
              placeholder="Offers, dates, things to mention or avoid."
              className={inputClass}
            />
          </Field>
          <Field label="Language" name="language">
            <select
              key={brandId}
              id="language"
              name="language"
              defaultValue={language}
              className={inputClass}
            >
              <LanguageOptions />
            </select>
          </Field>
        </>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="submit"
          disabled={pending || (format === 'ARTICLE' && sites.length === 0)}
          className={buttonClass()}
        >
          {pending ? 'Adding…' : 'Add'}
        </button>
        {state.error ? (
          <span role="alert" className="text-[13px] text-danger">
            {state.error}
          </span>
        ) : (
          <span className="text-xs text-muted">Nothing is written until you start it.</span>
        )}
      </div>
    </form>
  );
}
