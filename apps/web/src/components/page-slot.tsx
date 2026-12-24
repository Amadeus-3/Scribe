'use client';

import type { ReactNode } from 'react';

/**
 * Put this between an HTML element and page content that may arrive late. When
 * the content is a direct child of the element, React resumes hydration one
 * level too deep, reports a mismatch (error 418) and redraws the whole page,
 * losing anything typed in the meantime. It has to be a client component: a
 * server one is gone by the time the browser hydrates.
 */
export function PageSlot({ children }: { children: ReactNode }) {
  return children;
}
