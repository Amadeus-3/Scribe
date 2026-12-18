'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';

// Reports React render errors in the App Router to Sentry (Spec §11).
export default function GlobalError({ error }: { error: Error & { digest?: string } }) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <html lang="en">
      <body
        style={{
          margin: 0,
          minHeight: '100dvh',
          display: 'grid',
          placeItems: 'center',
          background: '#0D0F14',
          color: '#F2F3EF',
          fontFamily: "'Schibsted Grotesk', ui-sans-serif, system-ui, sans-serif",
          padding: '2rem',
        }}
      >
        <main
          style={{
            maxWidth: 460,
            width: '100%',
            background: '#151821',
            border: '1px solid #2A2F40',
            borderRadius: 4,
            padding: '24px 28px',
          }}
        >
          <div
            style={{
              fontFamily: "'Martian Mono', ui-monospace, monospace",
              fontSize: 11,
              letterSpacing: '0.08em',
              textTransform: 'uppercase',
              color: '#FF6B57',
            }}
          >
            Scribe · Render error
          </div>
          <h2 style={{ margin: '10px 0 0', fontSize: 22, fontWeight: 700, letterSpacing: '-0.02em' }}>
            Something went wrong.
          </h2>
          <p style={{ margin: '8px 0 0', fontSize: 14, lineHeight: 1.55, color: '#A9B0C2' }}>
            The error was recorded. Reload the page or return to the dashboard.
          </p>
        </main>
      </body>
    </html>
  );
}
