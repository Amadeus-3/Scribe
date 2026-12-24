'use client';

import * as Sentry from '@sentry/nextjs';
import { useEffect } from 'react';
import { Card, buttonClass } from '@/components/ui';

/** Keeps the menu in place when one page fails, instead of replacing the whole app. */
export default function DashboardError({
  error,
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  useEffect(() => {
    Sentry.captureException(error);
  }, [error]);

  return (
    <Card title="Something went wrong">
      <div role="alert" className="space-y-4">
        <p className="text-sm text-muted">
          This page could not finish what you asked. Your last change may not have been saved. Try
          again, and check it before you go on.
        </p>
        <button type="button" onClick={reset} className={buttonClass({ variant: 'primary' })}>
          Try again
        </button>
      </div>
    </Card>
  );
}
