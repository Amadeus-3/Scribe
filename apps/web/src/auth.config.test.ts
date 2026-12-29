import { NextRequest } from 'next/server';
import { describe, expect, it } from 'vitest';
import { authConfig } from './auth.config';

// Auth.js swaps the address of the request for AUTH_URL before asking, so these
// requests carry the public address, as they do on a real server.
const ask = (path: string, options: { method?: string; signedIn?: boolean } = {}) =>
  authConfig.callbacks.authorized({
    auth: options.signedIn ? { user: { id: 'u1' }, expires: '' } : null,
    request: new NextRequest(`https://studio.example.com${path}`, { method: options.method }),
  } as unknown as Parameters<typeof authConfig.callbacks.authorized>[0]);

describe('who may open which page', () => {
  it('sends a visitor from the home page to the public introduction', () => {
    const answer = ask('/');
    if (!(answer instanceof Response)) throw new Error('expected a redirect');
    expect(answer.status).toBe(307);
    expect(answer.headers.get('location')).toBe('https://studio.example.com/welcome');
    // A rewrite to the public address makes the server fetch its own site.
    expect(answer.headers.get('x-middleware-rewrite')).toBeNull();
  });

  it('gives signed-in people their dashboard on the home page', () => {
    expect(ask('/', { signedIn: true })).toBe(true);
  });

  it('opens only the introduction and its icon to visitors, not what is near them', () => {
    expect(ask('/welcome')).toBe(true);
    expect(ask('/icon.svg')).toBe(true);
    for (const path of ['/welcome/x', '/inbox', '/settings', '/api/media/1', '/icon.svg/x']) {
      expect(ask(path), path).toBe(false);
    }
  });

  it('keeps actions sent to the home page behind the sign-in', () => {
    expect(ask('/', { method: 'POST' })).toBe(false);
  });
});
