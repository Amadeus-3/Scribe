import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import { Instrument_Serif, Martian_Mono, Schibsted_Grotesk } from 'next/font/google';
import './globals.css';

const display = Instrument_Serif({
  subsets: ['latin'],
  weight: '400',
  style: 'italic',
  variable: '--font-display',
});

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
  title: 'Plurafold — AI content studio',
  description:
    'Turn a brief into articles, carousels, stories and reels in your brand’s voice. Your team reviews every piece before it goes out.',
};

export default function RootLayout({ children }: { children: ReactNode }) {
  return (
    <html lang="en" className={`${schibsted.variable} ${martianMono.variable} ${display.variable}`}>
      <body>{children}</body>
    </html>
  );
}
