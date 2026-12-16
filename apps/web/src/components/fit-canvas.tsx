'use client';

import { useEffect, useRef, useState, type ReactNode } from 'react';

/**
 * Shows a full-size template canvas shrunk to whatever width its column has,
 * so a preview never spills over its neighbours on narrower screens.
 */
export function FitCanvas({
  width,
  height,
  children,
  className,
}: {
  width: number;
  height: number;
  children: ReactNode;
  className?: string;
}) {
  const frame = useRef<HTMLDivElement>(null);
  const [scale, setScale] = useState(0);

  useEffect(() => {
    const element = frame.current;
    if (!element) return;
    const observer = new ResizeObserver(([entry]) => {
      if (entry) setScale(entry.contentRect.width / width);
    });
    observer.observe(element);
    return () => observer.disconnect();
  }, [width]);

  return (
    <div
      ref={frame}
      className={`relative w-full overflow-hidden ${className ?? ''}`}
      style={{ aspectRatio: `${width} / ${height}` }}
    >
      {/* Hidden until measured, so it never flashes at full size. */}
      <div
        style={{
          width,
          height,
          transform: `scale(${scale})`,
          transformOrigin: 'top left',
          visibility: scale > 0 ? 'visible' : 'hidden',
        }}
      >
        {children}
      </div>
    </div>
  );
}
