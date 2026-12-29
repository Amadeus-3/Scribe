import type { Metadata } from 'next';
import type { ReactNode } from 'react';
import '@/app/studio.css';

/** Seen by the agency's clients, so nothing here names the tool behind it. */
export const metadata: Metadata = {
  title: 'Content for your approval',
  description: 'Look through your content and tell us what you think.',
  robots: { index: false, follow: false },
  referrer: 'no-referrer',
  // An empty icon: the tool's own would show in the client's browser tab.
  icons: { icon: 'data:,' },
};

export default function ClientLayout({ children }: { children: ReactNode }) {
  return (
    <main className="studio mx-auto min-h-dvh w-full max-w-[800px] px-4 pb-20 pt-8 text-fg sm:px-6 sm:pt-16">
      {children}
    </main>
  );
}
