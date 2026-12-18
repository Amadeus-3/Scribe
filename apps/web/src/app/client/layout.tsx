import type { Metadata } from 'next';
import type { ReactNode } from 'react';

/** Seen by the agency's clients, so nothing here names the tool behind it. */
export const metadata: Metadata = {
  title: 'Content for your approval',
  description: 'Look through your content and tell us what you think.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
};

export default function ClientLayout({ children }: { children: ReactNode }) {
  return (
    <main className="mx-auto min-h-dvh w-full max-w-[760px] px-4 py-8 text-fg sm:py-12">
      {children}
    </main>
  );
}
