/** A common 24-unit stroke grid keeps the navigation and the metric labels aligned. */
const paths = {
  overview: 'M3 4h7v7H3z M14 4h7v4h-7z M3 15h7v5H3z M14 12h7v8h-7z',
  inbox: 'M3 13l3-9h12l3 9v6a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z M3 13h5l2 3h4l2-3h5',
  calendar: 'M4 5h16a1 1 0 0 1 1 1v14H3V6a1 1 0 0 1 1-1ZM7 3v4m10-4v4M3 10h18M8 14h2m4 0h2M8 17h2',
  campaigns: 'M3 13 15 4v16L3 15z M3 13v2m4 2 1 4h3l-1-3M19 8l2-2m-2 6h3m-3 4 2 2',
  articles: 'M5 3h10l4 4v14H5zM14 3v5h5M9 12h6M9 16h4',
  assets: 'm12 3 10 5-10 5L2 8zM2 12l10 5 10-5M2 16l10 5 10-5',
  media:
    'M5 4h14q2 0 2 2v12q0 2-2 2H5q-2 0-2-2V6q0-2 2-2ZM3 17l5-5 4 4 4-5 5 6M10 8a1 1 0 1 1-2 0 1 1 0 1 1 2 0Z',
  brands: 'M12 2l3 7 7 3-7 3-3 7-3-7-7-3 7-3zM18 4h4m-2-2v4',
  sites: 'M22 12A10 10 0 1 1 2 12a10 10 0 0 1 20 0ZM2 12h20M12 2c6 5 6 15 0 20-6-5-6-15 0-20Z',
  settings:
    'M3 6h4m4 0h10M3 18h4m4 0h10M3 12h10m4 0h4M11 6a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM11 18a2 2 0 1 1-4 0 2 2 0 0 1 4 0ZM17 12a2 2 0 1 1-4 0 2 2 0 0 1 4 0Z',
  guide: 'M12 6C10 4 7 3 3 4v14c4-1 7 0 9 2 2-2 5-3 9-2V4c-4-1-7 0-9 2Zm0 0v14',
  budget: 'M3 7h16a1 1 0 0 1 1 1v11H5a2 2 0 0 1-2-2V6q0-2 2-2h12v3m3 4h-5v4h5',
  approved: 'M4 12l5 5L20 6',
  failed: 'M12 3 2 20h20zM12 9v4m0 3v.3',
  published: 'M3 11 21 3l-7 18-3-7zM11 14 21 3',
  signout: 'M10 4H4v16h6m-1-8h12m-5-5 5 5-5 5',
  arrow: 'M5 12h14m-6-6 6 6-6 6',
  spark: 'M12 1v22M1 12h22M6.5 2.5l11 19m-15-15 19 11m-19 0 19-11m-15 15 11-19',
} as const;

export type StudioIconName = keyof typeof paths;

export function StudioIcon({ name, size = 19 }: { name: StudioIconName; size?: number }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth={name === 'spark' ? 2.5 : 1.7}
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className="shrink-0"
    >
      <path d={paths[name]} />
    </svg>
  );
}
