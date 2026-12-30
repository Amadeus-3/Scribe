'use client';

import { useEffect } from 'react';
import { fontCssHref } from '@/lib/brand-fonts';

/**
 * Loads the fonts of a design preview. Added after the page is shown, because a
 * stylesheet in the page itself would hold everything back while a font is slow.
 */
export function BrandFonts({ families }: { families: string[] }) {
  const href = fontCssHref(families);
  useEffect(() => {
    const link = document.createElement('link');
    link.rel = 'stylesheet';
    link.href = href;
    document.head.append(link);
    return () => link.remove();
  }, [href]);
  return null;
}
