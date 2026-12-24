import { CredentialsSignin } from 'next-auth';

/**
 * How "right password, address not confirmed yet" travels from the Credentials
 * `authorize` callback to the login form. Auth.js turns a `null` from
 * `authorize` into a plain CredentialsSignin, so the reason would be lost;
 * throwing a subclass with its own `code` keeps it. A server-action `signIn`
 * rethrows the error as is (it calls Auth.js in raw mode), and core only reports
 * this reason after the password matched, so it tells nobody else anything.
 */
export const UNVERIFIED_SIGN_IN_CODE = 'unverified';

export class UnverifiedEmailSignin extends CredentialsSignin {
  override code = UNVERIFIED_SIGN_IN_CODE;
}

export function isUnverifiedSignIn(error: unknown): boolean {
  return error instanceof CredentialsSignin && error.code === UNVERIFIED_SIGN_IN_CODE;
}
