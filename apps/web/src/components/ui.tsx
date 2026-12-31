import type { ReactNode } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { StudioIcon, type StudioIconName } from './studio-icons';
import { CropMarks, CrossMark, PlurafoldMark } from '@/components/brand';

export const inputClass =
  'w-full min-h-11 rounded-xl border border-border-field bg-bg px-3 py-2 text-sm text-fg outline-none transition placeholder:text-caption focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-dashed disabled:border-ink-500 disabled:text-caption';

export type ButtonVariant = 'approve' | 'primary' | 'secondary' | 'ghost' | 'danger';
export type ButtonSize = 'default' | 'sm';

export function buttonClass({
  variant = 'primary',
  size = 'default',
  className,
}: {
  variant?: ButtonVariant;
  size?: ButtonSize;
  className?: string;
} = {}) {
  const variants: Record<ButtonVariant, string> = {
    approve: 'border-0 rounded-full text-ink-950 font-bold active:translate-y-px',
    primary:
      'border border-transparent rounded-full bg-paper text-ink-950 font-bold hover:bg-white active:bg-[#D9DBD4] active:translate-y-px',
    secondary:
      'border border-border-field rounded-xl bg-panel-2 text-fg font-semibold hover:border-caption hover:bg-panel-3 active:bg-panel active:translate-y-px',
    ghost:
      'border border-transparent rounded-xl bg-transparent text-accent font-semibold hover:bg-panel-2/60 hover:text-fg',
    danger:
      'border border-danger rounded-full bg-transparent text-danger font-semibold hover:bg-danger/10 hover:text-[#FF8A7A] active:bg-danger/20 active:translate-y-px',
  };
  const sizes: Record<ButtonSize, string> = {
    default: variant === 'approve' ? 'h-11 pl-[18px] pr-5 text-sm' : 'h-11 px-4 text-sm',
    sm:
      variant === 'approve' ? 'min-h-11 pl-4 pr-[18px] text-[13px]' : 'min-h-11 px-3.5 text-[13px]',
  };

  return clsx(
    'ui-button inline-flex items-center justify-center gap-2 whitespace-nowrap transition cursor-pointer disabled:pointer-events-none disabled:border disabled:border-dashed disabled:border-ink-500 disabled:bg-transparent disabled:text-caption',
    `ui-${variant}`,
    variants[variant],
    sizes[size],
    className,
  );
}

export function PageHeader({
  eyebrow,
  eyebrowTone = 'blue',
  title,
  lead,
  description,
  actions,
}: {
  eyebrow?: string;
  eyebrowTone?: 'blue' | 'warn' | 'muted';
  title: string;
  lead?: string;
  description?: string;
  actions?: ReactNode;
}) {
  const eyebrowColors = {
    blue: 'text-accent',
    warn: 'text-warn',
    muted: 'text-muted',
  }[eyebrowTone];

  return (
    <div className="studio-heading">
      <div className="min-w-0">
        {eyebrow ? (
          <div className={clsx('studio-label studio-eyebrow', eyebrowColors)}>
            <StudioIcon name="spark" size={18} /> {eyebrow}
          </div>
        ) : null}
        <h1>
          {lead ? (
            <>
              {lead} <em>{title}</em>
            </>
          ) : (
            title
          )}
        </h1>
        {description ? (
          <p className="mt-3 max-w-2xl text-[15px] leading-[1.55] text-muted">{description}</p>
        ) : null}
      </div>
      {actions ? (
        <div className="flex max-w-full flex-wrap items-center gap-2.5">{actions}</div>
      ) : null}
    </div>
  );
}

export function Card({
  id,
  title,
  description,
  actions,
  cropMarks = false,
  padded = true,
  className,
  children,
}: {
  id?: string;
  title?: string;
  description?: string;
  actions?: ReactNode;
  cropMarks?: boolean;
  padded?: boolean;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section
      id={id}
      className={clsx(
        'studio-card relative min-w-0 rounded-xl border border-border bg-panel',
        className,
      )}
    >
      {cropMarks ? <CropMarks /> : null}
      {title || description || actions ? (
        <div className="studio-card-head flex flex-wrap items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="min-w-0">
            {title ? (
              <h2 className="text-[17px] font-bold tracking-[-0.01em] text-fg">{title}</h2>
            ) : null}
            {description ? (
              <p className="mt-1 max-w-2xl text-[13px] leading-5 text-muted">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="max-w-full">{actions}</div> : null}
        </div>
      ) : null}
      <div className={clsx('min-w-0', padded ? 'p-5' : '')}>{children}</div>
    </section>
  );
}

export function Field({
  label,
  name,
  meta,
  hint,
  hintTone = 'muted',
  children,
  className,
}: {
  label: string;
  name?: string;
  meta?: ReactNode;
  hint?: string;
  hintTone?: 'muted' | 'warn' | 'danger';
  children: ReactNode;
  className?: string;
}) {
  const hintColor = {
    muted: 'text-muted',
    warn: 'text-warn',
    danger: 'text-danger',
  }[hintTone];

  return (
    <label className={clsx('grid min-w-0 gap-1.5 text-sm', className)} htmlFor={name}>
      <span className="flex items-center justify-between gap-2 text-[13px] font-semibold text-fg">
        <span>{label}</span>
        {meta ? <span className="font-mono text-[11px] font-normal">{meta}</span> : null}
      </span>
      {children}
      {hint ? <span className={clsx('text-xs leading-5', hintColor)}>{hint}</span> : null}
    </label>
  );
}

export function Disclosure({
  summary,
  hint,
  defaultOpen = false,
  children,
}: {
  summary: string;
  hint?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  return (
    <details open={defaultOpen} className="group rounded-xl border border-border bg-bg">
      <summary className="flex min-h-11 cursor-pointer list-none items-center justify-between gap-2.5 px-3.5 text-sm font-semibold text-fg [&::-webkit-details-marker]:hidden">
        <span>{summary}</span>
        <span className="flex items-center gap-2.5 font-mono text-[11px] font-normal text-muted">
          {hint ? <span>{hint}</span> : null}
          <svg
            width="14"
            height="14"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2"
            aria-hidden="true"
            className="text-muted transition-transform group-open:rotate-180"
          >
            <path d="M7 10l5 5 5-5" />
          </svg>
        </span>
      </summary>
      <div className="grid gap-3 border-t border-border px-3.5 py-3">{children}</div>
    </details>
  );
}

export type BadgeTone =
  | 'default'
  | 'ok'
  | 'warn'
  | 'danger'
  | 'muted'
  | 'signed'
  | 'retired'
  | 'pill';

export function Badge({
  children,
  tone = 'default',
  className,
}: {
  children: ReactNode;
  tone?: BadgeTone;
  className?: string;
}) {
  const tones: Record<BadgeTone, string> = {
    default: 'rounded-md border border-accent bg-transparent px-2 py-1 text-accent',
    ok: 'rounded-md border border-accent bg-transparent px-2 py-1 text-accent',
    warn: 'rounded-md border border-warn-line bg-warn-soft px-2 py-1 text-warn',
    signed:
      'rounded-md border border-transparent bg-lime px-[9px] py-[5px] text-ink-950 font-medium',
    danger: 'rounded-md border border-danger bg-transparent px-2 py-1 text-danger',
    retired: 'rounded-md border border-dashed border-ink-500 bg-transparent px-2 py-1 text-muted',
    muted: 'rounded-md border border-border bg-panel-2 px-2 py-1 text-muted',
    pill: 'rounded-full border-0 bg-panel-2 px-2.5 py-1 text-fg font-semibold',
  };

  return (
    <span
      className={clsx(
        'studio-badge inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-[11px] leading-none',
        `studio-badge-${tone}`,
        tones[tone],
        className,
      )}
    >
      {children}
    </span>
  );
}

const SIGNED_STATUSES = new Set(['APPROVED', 'PUBLISHING', 'PUBLISHED', 'DONE']);
const WAITING_STATUSES = new Set(['PENDING_REVIEW', 'CHANGES_REQUESTED', 'IN_REVIEW', 'PAUSED']);
const STOPPED_STATUSES = new Set([
  'QA_FAILED',
  'PUBLISH_FAILED',
  'REJECTED',
  'GENERATION_FAILED',
  'RENDER_FAILED',
  'FAILED',
  'DISABLED',
]);
const RETIRED_STATUSES = new Set(['ARCHIVED', 'SKIPPED']);

function formatStatusLabel(status: string): string {
  if (status === 'BRIEF_APPROVED') return 'brief ok';
  return status.replaceAll('_', ' ').toLowerCase();
}

export function StatusBadge({ status }: { status: string }) {
  const label = formatStatusLabel(status);

  if (SIGNED_STATUSES.has(status)) {
    return <Badge tone="signed">{label}</Badge>;
  }
  if (WAITING_STATUSES.has(status)) {
    return <Badge tone="warn">{label}</Badge>;
  }
  if (STOPPED_STATUSES.has(status)) {
    return (
      <Badge tone="danger">
        <CrossMark size={9} />
        <span>{label}</span>
      </Badge>
    );
  }
  if (RETIRED_STATUSES.has(status)) {
    return <Badge tone="retired">{label}</Badge>;
  }
  return <Badge tone="default">{label}</Badge>;
}

export function Stat({
  icon,
  label,
  value,
  valueTone = 'default',
  description,
  progress,
}: {
  label: string;
  icon: StudioIconName;
  value: ReactNode;
  valueTone?: 'default' | 'blue' | 'warn' | 'danger';
  description?: ReactNode;
  progress?: { pct: number; label: string };
}) {
  const toneClass = {
    default: 'text-fg',
    blue: 'text-accent',
    warn: 'text-warn',
    danger: 'text-danger',
  }[valueTone];

  return (
    <div className="studio-stat">
      <div className="flex items-center gap-2 text-[13px] font-medium text-muted">
        <StudioIcon name={icon} size={16} />
        {label}
      </div>
      <div
        className={clsx(
          'mt-3 text-[34px] font-semibold tracking-[-0.055em] leading-tight tabular-nums',
          toneClass,
        )}
      >
        {value}
      </div>
      {progress ? (
        <div
          role="img"
          aria-label={progress.label}
          className="mt-2 h-1 w-full bg-panel-2 rounded-full overflow-hidden"
        >
          <div
            className="h-1 bg-accent"
            style={{ width: `${Math.max(0, Math.min(100, progress.pct))}%` }}
          />
        </div>
      ) : null}
      {description ? (
        <div className="mt-1.5 text-xs leading-5 text-muted">{description}</div>
      ) : null}
    </div>
  );
}

export function EmptyState({
  title,
  description,
  action,
}: {
  title: string;
  description?: string;
  action?: ReactNode;
}) {
  return (
    <div className="studio-empty grid justify-items-center gap-2 rounded-xl border border-dashed border-border-field px-5 py-7 text-center">
      <span className="studio-empty-mark" aria-hidden="true">
        <PlurafoldMark size={36} />
      </span>
      <div className="text-[15px] font-bold text-fg">{title}</div>
      {description ? (
        <p className="max-w-xs text-[13px] leading-5 text-muted">{description}</p>
      ) : null}
      {action ? <div className="mt-2">{action}</div> : null}
    </div>
  );
}

export function StepList({
  steps,
  progress = true,
}: {
  steps: Array<{
    label: string;
    description?: string;
    note?: string;
    who?: string;
    href?: string;
    done?: boolean;
    actionLabel?: string;
  }>;
  /** False for steps that are repeated, so none of them is ever “the next one”. */
  progress?: boolean;
}) {
  const currentIdx = progress ? steps.findIndex((s) => !s.done) : -1;

  return (
    <ol className="grid gap-1">
      {steps.map((step, index) => {
        const isCurrent = index === currentIdx;
        const num = String(index + 1).padStart(2, '0');
        const actionText = step.actionLabel ?? (step.done ? 'Edit' : 'Open');

        return (
          <li
            key={`${step.label}-${index}`}
            aria-current={isCurrent ? 'step' : undefined}
            className={clsx(
              'flex flex-wrap items-center gap-3.5 rounded-xl px-4 py-3.5',
              isCurrent && 'bg-panel-2',
            )}
          >
            {step.done ? (
              <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-fg text-bg">
                <svg
                  width="13"
                  height="13"
                  viewBox="0 0 24 24"
                  fill="none"
                  stroke="currentColor"
                  strokeWidth="3"
                  aria-hidden="true"
                >
                  <path d="M5 12l5 5 9-10" />
                </svg>
              </span>
            ) : (
              <span
                className={clsx(
                  'flex size-7 shrink-0 items-center justify-center rounded-full border font-mono text-xs',
                  isCurrent ? 'border-accent text-accent' : 'border-border-field text-muted',
                )}
              >
                {num}
              </span>
            )}
            <span className="min-w-0 flex-1 basis-[220px]">
              <span
                className={clsx(
                  'block text-[15px] font-bold',
                  progress && !step.done && !isCurrent ? 'text-fg-soft' : 'text-fg',
                )}
              >
                {step.label}
              </span>
              {step.description ? (
                <span className="mt-0.5 block text-[13px] leading-5 text-muted">
                  {step.description}
                </span>
              ) : null}
              {step.note ? (
                <span className="mt-1 block text-[13px] leading-5 text-warn">{step.note}</span>
              ) : null}
              {step.who ? (
                <span className="mt-1 block text-xs text-muted">Who: {step.who}</span>
              ) : null}
            </span>
            {step.href ? (
              <Link
                href={step.href}
                className={buttonClass({
                  variant: isCurrent ? 'primary' : step.done ? 'ghost' : 'secondary',
                  size: 'sm',
                  // Wrapped below on a phone, it lines up with the text, not the number.
                  className: step.done ? 'max-[460px]:ml-7' : 'max-[460px]:ml-[42px]',
                })}
              >
                {actionText}
                {step.actionLabel ? null : <span className="sr-only">: {step.label}</span>}
              </Link>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
