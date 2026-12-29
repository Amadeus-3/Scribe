import { describe, expect, it } from 'vitest';
import { dashboardHeadline } from './dashboard-headline';

const editor = { canCreate: true };

describe('dashboardHeadline', () => {
  it('asks for a review first when pieces are waiting, even if a publish failed', () => {
    expect(dashboardHeadline({ ...editor, waiting: 3, failed: 2 })).toEqual({
      lead: '3 pieces',
      emphasis: 'to review.',
      action: { href: '/inbox', label: 'Open inbox' },
    });
    expect(dashboardHeadline({ ...editor, waiting: 1, failed: 0 }).lead).toBe('One piece');
  });

  it('says that publishing failed when nothing is waiting, and leads to those articles', () => {
    expect(dashboardHeadline({ ...editor, waiting: 0, failed: 2 })).toEqual({
      lead: '2 articles',
      emphasis: 'not published.',
      action: { href: '/articles', label: 'See articles' },
    });
    expect(dashboardHeadline({ ...editor, waiting: 0, failed: 1 }).lead).toBe('One article');
  });

  it('leads to making something when there is nothing to fix', () => {
    expect(dashboardHeadline({ ...editor, waiting: 0, failed: 0 })).toEqual({
      lead: 'What will you',
      emphasis: 'make today?',
      action: { href: '/sites', label: 'Create article' },
    });
  });

  it('does not offer to create to someone who may only read', () => {
    expect(dashboardHeadline({ canCreate: false, waiting: 0, failed: 0 }).action).toEqual({
      href: '/articles',
      label: 'See articles',
    });
  });
});
