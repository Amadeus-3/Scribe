import { describe, expect, it } from 'vitest';
import { dashboardHeadline } from './dashboard-headline';

describe('dashboardHeadline', () => {
  it('asks for a review first when pieces are waiting, even if a publish failed', () => {
    expect(dashboardHeadline({ waiting: 3, failed: 2 })).toEqual({
      lead: '3 pieces',
      emphasis: 'to review.',
      action: { href: '/inbox', label: 'Open inbox' },
    });
    expect(dashboardHeadline({ waiting: 1, failed: 0 }).lead).toBe('One piece');
  });

  it('says that publishing failed when nothing is waiting, and leads to those articles', () => {
    expect(dashboardHeadline({ waiting: 0, failed: 2 })).toEqual({
      lead: '2 articles',
      emphasis: 'not published.',
      action: { href: '/articles', label: 'See articles' },
    });
    expect(dashboardHeadline({ waiting: 0, failed: 1 }).lead).toBe('One article');
  });

  it('invites people to make something when there is nothing to fix', () => {
    expect(dashboardHeadline({ waiting: 0, failed: 0 })).toEqual({
      lead: 'What will you',
      emphasis: 'make today?',
      action: { href: '/inbox', label: 'Open inbox' },
    });
  });
});
