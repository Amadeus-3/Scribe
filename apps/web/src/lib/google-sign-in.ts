import type { GoogleSignInFailure } from '@scribe/core';

/**
 * Google's OAuth client, or null when the operator has not set one up.
 * Read straight from process.env (both are declared in the core env schema):
 * auth.ts calls this while modules load, and `next build` runs without the
 * server's environment, where the full getEnv() check would fail.
 */
export function googleSignInCredentials(): { clientId: string; clientSecret: string } | null {
  const clientId = process.env.AUTH_GOOGLE_ID?.trim();
  const clientSecret = process.env.AUTH_GOOGLE_SECRET?.trim();
  return clientId && clientSecret ? { clientId, clientSecret } : null;
}

export function googleSignInEnabled(): boolean {
  return googleSignInCredentials() !== null;
}

/** The ?error= value the login page receives for each refused Google sign-in. */
export const GOOGLE_REFUSAL_CODE: Record<GoogleSignInFailure, string> = {
  invalid_input: 'google_failed',
  unverified_email: 'google_unverified',
  unknown_email: 'google_not_invited',
  disabled: 'google_disabled',
  google_account_mismatch: 'google_mismatch',
};

/**
 * What the login page says for an ?error= code. The person has just proved
 * they own the Google email, so naming the reason reveals nothing about
 * anyone else's account.
 */
export function signInErrorMessage(code: string): string {
  switch (code) {
    case 'google_not_invited':
      return 'No Plurafold account uses that Google email. Ask an admin to invite it, then try again.';
    case 'google_unverified':
      return 'Google has not verified that email address, so it cannot be used to sign in.';
    case 'google_disabled':
      return 'That account is disabled. Ask an admin to enable it.';
    case 'google_mismatch':
      return 'A different Google account is already linked to this email. Sign in with that one, or with your password.';
    case 'google_failed':
    case 'OAuthSignin':
    case 'OAuthCallbackError':
    case 'OAuthCallback':
    case 'AccessDenied':
    case 'Callback':
      return 'Google sign-in did not finish. Try again.';
    default:
      return 'Your session ended. Sign in again.';
  }
}
