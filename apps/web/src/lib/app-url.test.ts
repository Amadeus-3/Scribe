import { describe, expect, it, vi } from 'vitest';
import { safeRedirectPath } from './app-url';

vi.mock('@scribe/core', () => ({
  getEnv: () => ({ APP_BASE_URL: 'https://scribe.example.com' }),
}));

describe('safeRedirectPath', () => {
  it('keeps a path on this instance', () => {
    expect(safeRedirectPath('/settings?tab=team#invite')).toBe('/settings?tab=team#invite');
  });

  // The auth middleware sends the full address of the page that was asked for.
  it('reduces an absolute URL on this instance to its path', () => {
    expect(safeRedirectPath('https://scribe.example.com/settings?tab=team')).toBe(
      '/settings?tab=team',
    );
    expect(safeRedirectPath('https://scribe.example.com/')).toBe('/');
  });

  it.each([
    'https://evil.example/settings',
    'https://scribe.example.com.evil.example/settings',
    'https://scribe.example.com@evil.example/settings',
    'http://scribe.example.com/settings',
    'https://scribe.example.com:8443/settings',
    '//evil.example',
    '/\\evil.example',
    '/\t/evil.example',
    'https://scribe.example.com//evil.example',
    '/.//evil.example',
    'javascript:alert(1)',
    'data:text/html,hi',
  ])('sends %j to the home page', (candidate) => {
    expect(safeRedirectPath(candidate)).toBe('/');
  });

  it.each([undefined, null, '', 'https://', ['/settings']])(
    'sends the unusable value %j to the home page',
    (candidate) => {
      expect(safeRedirectPath(candidate)).toBe('/');
    },
  );
});
