import { describe, expect, it } from 'vitest';
import { AuthError, CredentialsSignin } from 'next-auth';
import { UnverifiedEmailSignin, isUnverifiedSignIn } from './unverified-sign-in';

describe('unverified sign-in', () => {
  it('is a CredentialsSignin carrying its own code', () => {
    const error = new UnverifiedEmailSignin();
    // establishSession checks the Auth.js type for every other failure.
    expect(error).toBeInstanceOf(AuthError);
    expect(error.type).toBe('CredentialsSignin');
    expect(error.code).toBe('unverified');
    expect(isUnverifiedSignIn(error)).toBe(true);
  });

  it('does not match an ordinary wrong-password failure', () => {
    expect(isUnverifiedSignIn(new CredentialsSignin())).toBe(false);
    expect(isUnverifiedSignIn(new Error('unverified'))).toBe(false);
  });
});
