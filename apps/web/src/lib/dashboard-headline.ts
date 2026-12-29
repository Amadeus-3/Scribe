/** The first line people read after signing in: the most urgent thing, and where to do it. */
export function dashboardHeadline({ waiting, failed }: { waiting: number; failed: number }): {
  lead: string;
  emphasis: string;
  action: { href: string; label: string };
} {
  const inbox = { href: '/inbox', label: 'Open inbox' };
  if (waiting > 0) {
    return {
      lead: waiting === 1 ? 'One piece' : `${waiting} pieces`,
      emphasis: 'to review.',
      action: inbox,
    };
  }
  if (failed > 0) {
    return {
      lead: failed === 1 ? 'One article' : `${failed} articles`,
      emphasis: 'not published.',
      action: { href: '/articles', label: 'See articles' },
    };
  }
  return { lead: 'What will you', emphasis: 'make today?', action: inbox };
}
