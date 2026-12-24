import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  GOOGLE_REFUSAL_CODE,
  googleSignInCredentials,
  googleSignInEnabled,
  signInErrorMessage,
} from './google-sign-in';

describe('google sign-in config', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('is on only when both the client id and secret are set', () => {
    vi.stubEnv('AUTH_GOOGLE_ID', 'id.apps.googleusercontent.com');
    vi.stubEnv('AUTH_GOOGLE_SECRET', '');
    expect(googleSignInEnabled()).toBe(false);
    vi.stubEnv('AUTH_GOOGLE_SECRET', ' secret ');
    expect(googleSignInCredentials()).toEqual({
      clientId: 'id.apps.googleusercontent.com',
      clientSecret: 'secret',
    });
  });
});

describe('signInErrorMessage', () => {
  it('explains every refused Google sign-in instead of "session ended"', () => {
    const fallback = signInErrorMessage('SessionRequired');
    for (const code of Object.values(GOOGLE_REFUSAL_CODE)) {
      expect(signInErrorMessage(code)).not.toBe(fallback);
    }
    expect(signInErrorMessage('google_unverified')).toMatch(/not verified/);
  });

  it('has no "not invited" refusal: an unknown Google email now gets an account', () => {
    expect(Object.values(GOOGLE_REFUSAL_CODE)).not.toContain('google_not_invited');
  });

  it('treats a cancelled or broken Google round trip as "did not finish"', () => {
    expect(signInErrorMessage('OAuthCallbackError')).toMatch(/did not finish/);
    expect(signInErrorMessage('AccessDenied')).toMatch(/did not finish/);
  });
});
