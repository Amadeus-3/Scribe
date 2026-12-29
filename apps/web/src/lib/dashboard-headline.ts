/** The first line people read after signing in: the most urgent thing, and where to do it. */
export function dashboardHeadline({
  waiting,
  failed,
  canCreate,
}: {
  waiting: number;
  failed: number;
  canCreate: boolean;
}): {
  lead: string;
  emphasis: string;
  action: { href: string; label: string };
} {
  const articles = { href: '/articles', label: 'See articles' };
  if (waiting > 0) {
    return {
      lead: waiting === 1 ? 'One piece' : `${waiting} pieces`,
      emphasis: 'to review.',
      action: { href: '/inbox', label: 'Open inbox' },
    };
  }
  if (failed > 0) {
    return {
      lead: failed === 1 ? 'One article' : `${failed} articles`,
      emphasis: 'not published.',
      action: articles,
    };
  }
  return {
    lead: 'What will you',
    emphasis: 'make today?',
    action: canCreate ? { href: '/sites', label: 'Create article' } : articles,
  };
}
