import type { ReactNode } from 'react';
import Link from 'next/link';
import Image from 'next/image';
import lake from '@/app/welcome/art/lake.webp';
import summit from '@/app/welcome/art/summit.webp';
import sunset from '@/app/welcome/art/sunset.webp';
import { PlurafoldWordmark } from '@/components/brand';
import '@/app/studio.css';

/** Split-screen editorial shell for signed-out and OAuth consent routes . */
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
    <div className="studio grid min-h-dvh bg-bg text-fg max-lg:content-start lg:grid-cols-2">
      <section className="flex flex-col gap-8 overflow-hidden px-6 pt-6 lg:justify-between lg:p-12">
        <Link href="/welcome" className="self-start" aria-label="Plurafold home">
          <PlurafoldWordmark size="lg" variant="paper" />
        </Link>
        <div className="hidden lg:block text-center">
          <div className="text-[min(6.8vw,112px)] font-semibold leading-[1] tracking-[-0.07em]">
            One idea.
            <br />
            <em className="font-[family-name:var(--font-display)] font-normal tracking-[-0.04em] text-[1.1em]">
              Every format.
            </em>
          </div>
          <div className="brand-prints" aria-hidden="true">
            {[lake, summit, sunset].map((image) => (
              <Image key={image.src} src={image} unoptimized alt="" />
            ))}
          </div>
        </div>
        <div className="hidden font-mono text-[11px] uppercase tracking-wider lg:block">
          {instanceLabel ?? 'Plurafold / AI content studio'}
        </div>
      </section>

      <main className="flex min-w-0 items-start justify-center px-6 pb-12 pt-10 md:px-8 lg:items-center lg:border-l lg:border-border lg:bg-panel lg:py-12">
        <div className="grid w-full max-w-[380px] gap-5 [&_button[type=submit]]:w-full">
          <div>
            {eyebrow ? <div className="studio-label mb-2">{eyebrow}</div> : null}
            <h1 className="text-[38px] font-semibold leading-tight tracking-[-0.05em] text-fg">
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
