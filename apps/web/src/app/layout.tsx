import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { Martian_Mono, Schibsted_Grotesk } from 'next/font/google';
import './globals.css';

const schibsted = Schibsted_Grotesk({
  subsets: ['latin'],
  weight: 'variable',
  display: 'swap',
  variable: '--font-schibsted',
});

const martianMono = Martian_Mono({
  subsets: ['latin'],
  weight: ['400', '500', '700'],
  display: 'swap',
  variable: '--font-martian-mono',
});

export const metadata: Metadata = {
  title: 'Scribe — Machines draft. Humans publish.',
  description: 'Self-hosted SEO article engine with one mandatory human approval gate.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${schibsted.variable} ${martianMono.variable}`}>
      <body>{children}</body>
    </html>
  );
}
