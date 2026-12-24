import { describe, expect, it } from 'vitest';
import { firstInboxTab, inboxCount } from './inbox';

describe('which inbox tab opens first', () => {
  it('opens the one with work in it', () => {
    expect(firstInboxTab(undefined, { articles: 0, assets: 2 })).toBe('media');
    expect(firstInboxTab('all', { articles: 0, assets: 2 })).toBe('media');
    expect(firstInboxTab(undefined, { articles: 1, assets: 2 })).toBe('articles');
    expect(firstInboxTab(undefined, { articles: 0, assets: 0 })).toBe('articles');
  });

  it('follows a link that names one', () => {
    expect(firstInboxTab('REEL', { articles: 3, assets: 0 })).toBe('media');
    expect(firstInboxTab('ARTICLE', { articles: 0, assets: 2 })).toBe('articles');
  });
});

describe('the number next to Inbox', () => {
  const asset = { type: 'asset' as const, brandId: 'a', inReview: false };
  const article = { type: 'article' as const, brandId: 'a', inReview: true };

  it('counts a client request once, also when it is about another brand', () => {
    expect(inboxCount(2, [asset], null)).toBe(3);
    // Already one of the two waiting for review.
    expect(inboxCount(2, [article], null)).toBe(2);
    expect(inboxCount(2, [article], 'a')).toBe(2);
    // Only the brand picked in the menu is in the two.
    expect(inboxCount(2, [article], 'b')).toBe(3);
    // Published articles are not waiting for review.
    expect(inboxCount(2, [{ ...article, inReview: false }], null)).toBe(3);
  });
});
