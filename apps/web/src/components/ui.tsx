import type { ReactNode } from 'react';
import Link from 'next/link';
import clsx from 'clsx';
import { CropMarks, CrossMark, ScribeMark } from '@/components/brand';

export const inputClass =
  'w-full min-h-11 rounded-[4px] border border-border-field bg-bg px-3 py-2 text-sm text-fg outline-none transition placeholder:text-caption focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-accent disabled:cursor-not-allowed disabled:border-dashed disabled:border-ink-500 disabled:text-caption';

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
    approve:
      'btn-approve border-0 rounded-none text-ink-950 font-bold active:translate-y-px',
    primary:
      'border border-transparent rounded-[4px] bg-paper text-ink-950 font-bold hover:bg-white active:bg-[#D9DBD4] active:translate-y-px',
    secondary:
      'border border-border-field rounded-[4px] bg-panel-2 text-fg font-semibold hover:border-caption hover:bg-panel-3 active:bg-panel active:translate-y-px',
    ghost:
      'border border-transparent rounded-[4px] bg-transparent text-accent font-semibold hover:bg-panel-2/60 hover:text-fg',
    danger:
      'border border-danger rounded-[4px] bg-transparent text-danger font-semibold hover:bg-danger/10 hover:text-[#FF8A7A] active:bg-danger/20 active:translate-y-px',
  };
  const sizes: Record<ButtonSize, string> = {
    default: variant === 'approve' ? 'h-11 pl-[18px] pr-5 text-sm' : 'h-11 px-4 text-sm',
    sm: variant === 'approve' ? 'min-h-11 pl-4 pr-[18px] text-[13px]' : 'min-h-11 px-3.5 text-[13px]',
  };

  return clsx(
    'inline-flex items-center justify-center gap-2 whitespace-nowrap transition cursor-pointer disabled:pointer-events-none disabled:border disabled:border-dashed disabled:border-ink-500 disabled:bg-transparent disabled:text-caption',
    variants[variant],
    sizes[size],
    className,
  );
}

export function PageHeader({
  eyebrow,
  eyebrowTone = 'blue',
  title,
  description,
  actions,
}: {
  eyebrow?: string;
  eyebrowTone?: 'blue' | 'warn' | 'muted';
  title: string;
  description?: string;
  actions?: ReactNode;
}) {
  const eyebrowColors = {
    blue: 'text-accent',
    warn: 'text-warn',
    muted: 'text-muted',
  }[eyebrowTone];

  return (
    <div className="mb-6 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
      <div className="min-w-0">
        {eyebrow ? (
          <div
            className={clsx(
              'mb-2 font-mono text-[11px] uppercase tracking-[0.08em]',
              eyebrowColors,
            )}
          >
            {eyebrow}
          </div>
        ) : null}
        <h1 className="text-[clamp(28px,3vw,36px)] font-extrabold leading-[1.08] tracking-[-0.04em] text-fg">
          {title}
        </h1>
        {description ? (
          <p className="mt-2 max-w-3xl text-[15px] leading-[1.55] text-muted">{description}</p>
        ) : null}
      </div>
      {actions ? <div className="flex shrink-0 flex-wrap items-center gap-2.5">{actions}</div> : null}
    </div>
  );
}

export function Card({
  title,
  description,
  actions,
  cropMarks = false,
  padded = true,
  className,
  children,
}: {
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
      className={clsx(
        'relative min-w-0 rounded-[4px] border border-border bg-panel',
        className,
      )}
    >
      {cropMarks ? <CropMarks /> : null}
      {title || description || actions ? (
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
          <div className="min-w-0">
            {title ? (
              <h2 className="text-[17px] font-bold tracking-[-0.01em] text-fg">{title}</h2>
            ) : null}
            {description ? (
              <p className="mt-1 max-w-2xl text-[13px] leading-5 text-muted">{description}</p>
            ) : null}
          </div>
          {actions ? <div className="shrink-0">{actions}</div> : null}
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
    <label className={clsx('grid gap-1.5 text-sm', className)} htmlFor={name}>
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
    <details open={defaultOpen} className="group rounded-[4px] border border-border bg-bg">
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
    default: 'rounded-[3px] border border-accent bg-transparent px-2 py-1 text-accent',
    ok: 'rounded-[3px] border border-accent bg-transparent px-2 py-1 text-accent',
    warn: 'rounded-[3px] border border-warn bg-warn/12 px-2 py-1 text-warn',
    signed: 'rounded-[3px] border border-transparent bg-lime px-[9px] py-[5px] text-ink-950 font-medium',
    danger: 'rounded-[3px] border border-danger bg-transparent px-2 py-1 text-danger',
    retired: 'rounded-[3px] border border-dashed border-ink-500 bg-transparent px-2 py-1 text-muted',
    muted: 'rounded-[3px] border border-border bg-panel-2 px-2 py-1 text-muted',
    pill: 'rounded-full border-0 bg-panel-2 px-2.5 py-1 text-fg font-semibold',
  };

  return (
    <span
      className={clsx(
        'inline-flex items-center gap-1.5 whitespace-nowrap font-mono text-[11px] leading-none',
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
  label,
  value,
  valueTone = 'default',
  description,
  progress,
}: {
  label: string;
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
    <div className="rounded-[4px] border border-border bg-panel p-4">
      <div className="text-xs text-muted">{label}</div>
      <div className={clsx('mt-1 font-mono text-[28px] font-medium leading-tight', toneClass)}>
        {value}
      </div>
      {progress ? (
        <div
          role="img"
          aria-label={progress.label}
          className="mt-2 h-1 w-full bg-panel-2"
        >
          <div
            className="h-1 bg-accent"
            style={{ width: `${Math.max(0, Math.min(100, progress.pct))}%` }}
          />
        </div>
      ) : null}
      {description ? <div className="mt-1.5 text-xs leading-5 text-muted">{description}</div> : null}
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
    <div className="grid justify-items-center gap-2 rounded-[4px] border border-dashed border-border-field px-5 py-7 text-center">
      <ScribeMark size={36} variant="muted" />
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
}: {
  steps: Array<{
    label: string;
    description?: string;
    href?: string;
    done?: boolean;
    actionLabel?: string;
  }>;
}) {
  const currentIdx = steps.findIndex((s) => !s.done);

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
              'flex flex-wrap items-center gap-3.5 rounded-[4px] px-4 py-3.5',
              isCurrent && 'bg-panel-2',
            )}
          >
            {step.done ? (
              <span className="flex size-7 shrink-0 items-center justify-center rounded-[3px] bg-paper text-ink-950">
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
                  'flex size-7 shrink-0 items-center justify-center rounded-[3px] border font-mono text-xs',
                  isCurrent
                    ? 'border-accent text-accent'
                    : 'border-border-field text-muted',
                )}
              >
                {num}
              </span>
            )}
            <span className="min-w-0 flex-1 basis-[220px]">
              <span
                className={clsx(
                  'block text-[15px] font-bold',
                  !step.done && !isCurrent ? 'text-fg-soft' : 'text-fg',
                )}
              >
                {step.label}
              </span>
              {step.description ? (
                <span className="mt-0.5 block text-[13px] leading-5 text-muted">
                  {step.description}
                </span>
              ) : null}
            </span>
            {step.href ? (
              <Link
                href={step.href}
                className={buttonClass({
                  variant: isCurrent ? 'primary' : step.done ? 'ghost' : 'secondary',
                  size: 'sm',
                })}
              >
                {actionText}
              </Link>
            ) : null}
          </li>
        );
      })}
    </ol>
  );
}
