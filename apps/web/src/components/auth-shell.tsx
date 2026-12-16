import type { ReactNode } from 'react';
import { GateLine, ScribeWordmark } from '@/components/brand';

/** Split-screen editorial shell for signed-out and OAuth consent routes (Login.dc.html). */
export function AuthShell({
  eyebrow,
  title,
  description,
  children,
  footer,
  instanceLabel,
}: {
  eyebrow?: string;
  title: string;
  description?: string;
  children: ReactNode;
  footer?: ReactNode;
  instanceLabel?: string;
}) {
  return (
    <div className="flex min-h-dvh flex-wrap bg-bg text-fg">
      <section className="flex min-w-0 flex-[1_1_520px] flex-col justify-between gap-10 border-border px-5 pt-4 md:border-r md:px-14 md:py-12">
        <div className="flex items-center">
          <ScribeWordmark size="lg" />
        </div>

        <div className="hidden md:block">
          <div className="text-[clamp(48px,5.5vw,84px)] font-extrabold leading-[0.95] tracking-[-0.05em] text-fg">
            Nothing ships
            <br />
            without a
            <br />
            <span className="text-lime">signature.</span>
          </div>
          <GateLine className="mt-7 max-w-[460px]" />
        </div>

        <div className="hidden font-mono text-[11px] text-caption md:block">
          {instanceLabel ?? 'Self-hosted instance · human approval gate'}
        </div>
      </section>

      <main className="flex min-w-0 flex-[1_1_420px] items-start justify-center px-5 pb-10 pt-6 md:items-center md:px-8 md:py-12">
        <div className="grid w-full max-w-[380px] gap-4">
          <div>
            {eyebrow ? (
              <div className="mb-2 font-mono text-[11px] uppercase tracking-[0.08em] text-accent">
                {eyebrow}
              </div>
            ) : null}
            <h1 className="text-[30px] font-extrabold leading-tight tracking-[-0.035em] text-fg">
              {title}
            </h1>
            {description ? (
              <p className="mt-1.5 text-sm leading-6 text-muted">{description}</p>
            ) : null}
          </div>

          {children}

          {footer ? (
            <div className="mt-1 text-center text-[13px] leading-5 text-muted">{footer}</div>
          ) : null}
        </div>
      </main>
    </div>
  );
}
