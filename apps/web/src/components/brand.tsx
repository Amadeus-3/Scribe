import clsx from 'clsx';

export function PlurafoldMark({
  size = 32,
  variant = 'dark',
  className,
}: {
  size?: number;
  variant?: 'dark' | 'paper' | 'muted';
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 50 42"
      aria-hidden="true"
      className={clsx('shrink-0', className)}
      fill={variant === 'muted' ? 'currentColor' : '#ff5424'}
    >
      <path d="M2 40V9L12 4V34ZM13 34L15 4L26 2L21 31ZM22 32L29 4L39 8L29 33ZM30 34L41 12L48 20L36 37ZM36 39L47 25V40Z" />
    </svg>
  );
}

export function PlurafoldWordmark({
  size = 'md',
  variant = 'dark',
  className,
}: {
  size?: 'sm' | 'md' | 'lg';
  variant?: 'dark' | 'paper';
  className?: string;
}) {
  const sizes = {
    sm: { icon: 22, text: 'text-[20px]' },
    md: { icon: 31, text: 'text-[22px]' },
    lg: { icon: 37, text: 'text-[26px]' },
  }[size];

  return (
    <span className={clsx('inline-flex items-center gap-1.5', className)}>
      <PlurafoldMark size={sizes.icon} variant={variant} />
      <span
        className={clsx(
          'font-extrabold leading-none tracking-[-0.065em]',
          sizes.text,
          variant === 'paper' ? 'text-ink-950' : 'text-fg',
        )}
      >
        Plurafold
      </span>
    </span>
  );
}

/** Hairline corner brackets framing the focal draft or hero. */
export function CropMarks({
  tone = 'blue',
  offset = 10,
  size = 14,
}: {
  tone?: 'blue' | 'muted';
  offset?: number;
  size?: number;
}) {
  const borderClass = tone === 'blue' ? 'border-accent' : 'border-ink-500';
  const style = { width: size, height: size };
  return (
    <>
      <span
        aria-hidden="true"
        className={clsx('pointer-events-none absolute border-l border-t', borderClass)}
        style={{ ...style, left: offset, top: offset }}
      />
      <span
        aria-hidden="true"
        className={clsx('pointer-events-none absolute border-r border-t', borderClass)}
        style={{ ...style, right: offset, top: offset }}
      />
      <span
        aria-hidden="true"
        className={clsx('pointer-events-none absolute border-l border-b', borderClass)}
        style={{ ...style, left: offset, bottom: offset }}
      />
      <span
        aria-hidden="true"
        className={clsx('pointer-events-none absolute border-r border-b', borderClass)}
        style={{ ...style, right: offset, bottom: offset }}
      />
    </>
  );
}

/** The solid bar marks the handoff to a human reviewer. */
export function GateLine({
  showStartNode = false,
  className,
}: {
  showStartNode?: boolean;
  className?: string;
}) {
  return (
    <div
      aria-hidden="true"
      className={clsx('flex items-center gap-2 font-mono text-[11px]', className)}
    >
      {showStartNode ? <span className="size-2 shrink-0 border border-accent" /> : null}
      {showStartNode ? <span className="flex-1 border-t border-dashed border-accent" /> : null}
      <span className="text-accent">brief</span>
      <span className="flex-1 border-t border-dashed border-accent" />
      <span className="text-accent">draft</span>
      <span className="flex-1 border-t border-dashed border-accent" />
      <span className="text-accent">qa</span>
      <span className="flex-1 border-t border-dashed border-accent" />
      <span className="h-[18px] w-[2px] shrink-0 bg-lime" />
      <span className="text-lime">you</span>
    </div>
  );
}

/** Human signature tab — reserved exclusively for human approval records. */
export function SignatureTab({
  actor,
  time,
  prefix = 'SIGNED',
  className,
}: {
  actor: string;
  time?: string;
  prefix?: string;
  className?: string;
}) {
  return (
    <span
      className={clsx(
        'signature-tab inline-flex items-center gap-1.5 py-[6px] pl-3 pr-[14px] font-mono text-[11px] font-bold leading-none text-ink-950',
        className,
      )}
    >
      <span>{prefix}</span>
      <span aria-hidden="true">·</span>
      <span>{actor}</span>
      {time ? (
        <>
          <span aria-hidden="true">·</span>
          <span>{time}</span>
        </>
      ) : null}
    </span>
  );
}

export function CaretIndicator({
  size = 10,
  color = 'currentColor',
  strokeWidth = 9,
}: {
  size?: number;
  color?: string;
  strokeWidth?: number;
}) {
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="shrink-0">
      <path
        d="M8 38 L24 16 L40 38"
        fill="none"
        stroke={color}
        strokeWidth={strokeWidth}
        strokeLinecap="square"
      />
    </svg>
  );
}

export function CrossMark({
  size = 9,
  color = 'currentColor',
  className,
}: {
  size?: number;
  color?: string;
  className?: string;
}) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 10 10"
      aria-hidden="true"
      className={clsx('shrink-0', className)}
    >
      <path d="M2 2l6 6M8 2l-6 6" stroke={color} strokeWidth="1.6" />
    </svg>
  );
}

export function Spinner({ size = 14, className }: { size?: number; className?: string }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="3"
      aria-hidden="true"
      className={clsx('shrink-0 animate-spin motion-reduce:animate-none', className)}
    >
      <path d="M12 3a9 9 0 1 1-9 9" />
    </svg>
  );
}
