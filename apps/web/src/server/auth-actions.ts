'use server';

import { AuthError } from 'next-auth';
import {
  prisma,
  logger,
  getEnv,
  bootstrapAdmin,
  redeemAuthCode,
  requestPasswordReset,
  signUp,
  confirmEmail,
  resendEmailVerification,
  platformEmailConfigured,
  platformOrganizationId,
  rateLimit,
  retryAfterText,
  sendEmail,
  passwordResetEmail,
  verifyEmailEmail,
  accountExistsEmail,
  type IssuedCode,
  type SignUpResult,
} from '@scribe/core';
import { signIn, signOut } from '@/auth';
import { absoluteUrl, appHost, safeRedirectPath } from '@/lib/app-url';
import { clientIp } from '@/lib/client-ip';
import { isUnverifiedSignIn } from '@/lib/unverified-sign-in';
import { toState, str, type FormState } from './form-state';

/**
 * The public auth flows. Each one that ends signed in establishes the session
 * through Auth.js with the password the person just typed. Sign-up, email
 * confirmation and forgotten passwords need the platform's email sender;
 * nobody is signed in on these pages, so every email goes out as the platform.
 * Session-holding mutations (invite, reset links, change password) live in
 * actions.ts behind requireActor().
 */

export async function signOutAction(): Promise<void> {
  await signOut({ redirectTo: '/login' });
}

/**
 * Sign in via Auth.js. On success it throws Next's redirect, which must
 * propagate; only Auth.js's own failure is turned into form feedback.
 */
async function establishSession(
  email: string,
  password: string,
  redirectTo: string,
): Promise<FormState> {
  try {
    await signIn('credentials', { email, password, redirectTo });
  } catch (error) {
    // Only reachable with the right password (see auth.ts), so naming the
    // reason and echoing the address back reveals nothing to anyone else.
    if (isUnverifiedSignIn(error)) {
      return {
        ok: false,
        error: 'Confirm your email first: we sent you a link when you signed up.',
        unconfirmedEmail: email,
      };
    }
    if (error instanceof AuthError) {
      return {
        ok: false,
        error:
          error.type === 'CredentialsSignin'
            ? 'Invalid email or password.'
            : 'Sign-in failed. Please try again.',
      };
    }
    throw error;
  }
  return { ok: true };
}

function passwordsMatch(formData: FormData): FormState | null {
  if (str(formData.get('password')) !== str(formData.get('confirmPassword'))) {
    return { ok: false, error: 'The two passwords do not match.' };
  }
  return null;
}

/**
 * Start "Continue with Google". Auth.js answers with a redirect to Google's
 * consent page; who may come back in is decided by authenticateWithGoogle.
 * A server action (not a plain form post) so the cross-site redirect is a
 * navigation the CSP allows.
 */
export async function googleSignInAction(formData: FormData): Promise<void> {
  await signIn('google', { redirectTo: safeRedirectPath(formData.get('callbackUrl')) });
}

/** A refusal from one of the public-form rate limits, or null when the attempt may go ahead. */
async function limited(
  name: Parameters<typeof rateLimit>[0],
  keyParts: readonly string[],
  message: string,
): Promise<FormState | null> {
  const result = rateLimit(name, [await clientIp(), ...keyParts]);
  if (result.ok) return null;
  return { ok: false, error: `${message} Try again ${retryAfterText(result.retryAfterMs)}.` };
}

export async function loginAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const email = str(formData.get('email'));
  // Keyed by address too, so one office behind a shared IP is not locked out
  // by a colleague's typos, while guessing one account's password stays slow.
  const refused = await limited('signIn', [email], 'Too many sign-in attempts.');
  if (refused) return refused;
  return establishSession(
    email,
    str(formData.get('password')),
    safeRedirectPath(formData.get('callbackUrl')),
  );
}

/** Send the confirmation link for an unconfirmed sign-up (platform sender). */
async function deliverVerification(to: string, issued: IssuedCode): Promise<void> {
  await sendEmail(prisma, platformOrganizationId(), {
    to: [to],
    ...verifyEmailEmail({
      verifyUrl: absoluteUrl(`/verify?code=${issued.code}`),
      host: appHost(),
    }),
  });
}

/** The email that answers a sign-up: a confirmation link, or "you already have an account". */
async function deliverSignUpReply(result: SignUpResult): Promise<void> {
  if (result.kind === 'verify') {
    await deliverVerification(result.email, result.issued);
    return;
  }
  await sendEmail(prisma, platformOrganizationId(), {
    to: [result.email],
    ...accountExistsEmail({
      loginUrl: absoluteUrl('/login'),
      forgotUrl: absoluteUrl('/forgot'),
      host: appHost(),
    }),
  });
}

/**
 * Open sign-up: an account plus its own workspace, unconfirmed until the
 * emailed link is opened. The reply is the same whether or not the address
 * already has an account (that case gets an email saying so instead), so the
 * form never reveals which addresses are registered.
 */
export async function signUpAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const mismatch = passwordsMatch(formData);
  if (mismatch) return mismatch;
  const refused = await limited('signUp', [], 'Too many sign-ups from this network.');
  if (refused) return refused;
  // Without email nobody could ever confirm, so refuse before creating anything.
  if (!(await platformEmailConfigured(prisma))) {
    return {
      ok: false,
      error: 'Sign-up is not available on this server yet: it has no email delivery.',
    };
  }
  let result: SignUpResult;
  try {
    result = await signUp(prisma, {
      name: str(formData.get('name')),
      email: str(formData.get('email')),
      password: str(formData.get('password')),
      workspaceName: str(formData.get('workspaceName')),
    });
  } catch (e) {
    return toState('auth.signUp', e);
  }
  try {
    await deliverSignUpReply(result);
  } catch (e) {
    // Saying the send failed would tell the two cases apart; the person can
    // ask for a new link from the sign-in page.
    logger.warn({ errorType: e instanceof Error ? e.name : typeof e }, 'sign-up email failed');
  }
  return {
    ok: true,
    message: `Check your inbox: we sent a link to ${result.email} to confirm it. It is valid for 24 hours.`,
  };
}

/** The emailed link plus the sign-up password switch the account on and sign it in. */
export async function confirmEmailAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const password = str(formData.get('password'));
  let email: string;
  try {
    ({ email } = await confirmEmail(prisma, { code: str(formData.get('code')), password }));
  } catch (e) {
    return toState('auth.confirmEmail', e);
  }
  return establishSession(email, password, '/settings?welcome=1');
}

/** Same reply for every address: only an unconfirmed one actually gets a link. */
export async function resendVerificationAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const email = str(formData.get('email'));
  const refused = await limited('verifyResend', [email], 'Too many requests.');
  if (refused) return refused;
  try {
    await resendEmailVerification(prisma, email, deliverVerification);
  } catch (e) {
    logger.warn(
      { errorType: e instanceof Error ? e.name : typeof e },
      'verification resend failed',
    );
  }
  return {
    ok: true,
    message: 'If that address is waiting for confirmation, a new link is on its way.',
  };
}

export async function setupAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const mismatch = passwordsMatch(formData);
  if (mismatch) return mismatch;
  const email = str(formData.get('email'));
  const password = str(formData.get('password'));
  try {
    await bootstrapAdmin(
      prisma,
      {
        email,
        name: str(formData.get('name')),
        password,
        setupToken: str(formData.get('setupToken')),
      },
      { requiredSetupToken: getEnv().SETUP_TOKEN },
    );
  } catch (e) {
    return toState('auth.setup', e);
  }
  return establishSession(email, password, '/settings?welcome=1');
}

export async function joinAction(_prev: FormState, formData: FormData): Promise<FormState> {
  const mismatch = passwordsMatch(formData);
  if (mismatch) return mismatch;
  const password = str(formData.get('password'));
  let email: string;
  try {
    ({ email } = await redeemAuthCode(prisma, 'INVITE', {
      code: str(formData.get('code')),
      password,
    }));
  } catch (e) {
    return toState('auth.join', e);
  }
  return establishSession(email, password, '/');
}

export async function resetPasswordAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const mismatch = passwordsMatch(formData);
  if (mismatch) return mismatch;
  const password = str(formData.get('password'));
  let email: string;
  try {
    ({ email } = await redeemAuthCode(prisma, 'PASSWORD_RESET', {
      code: str(formData.get('code')),
      password,
    }));
  } catch (e) {
    return toState('auth.reset', e);
  }
  return establishSession(email, password, '/');
}

const FORGOT_MESSAGE =
  'If that address has an account, a reset link is on its way. It is valid for one hour.';

/**
 * Same reply whether or not the address exists. Without the platform's email
 * sender there is nothing to send, and saying so reveals nothing (it does not
 * depend on the address), so the page can point at the admin.
 */
export async function forgotPasswordAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  const email = str(formData.get('email'));
  // Refusing says nothing about the address: it is counted whether or not it exists.
  const refused = await limited('passwordReset', [email], 'Too many requests.');
  if (refused) return refused;
  if (!(await platformEmailConfigured(prisma))) {
    return {
      ok: true,
      message:
        'This instance has no email delivery configured, so reset links cannot be emailed. Ask an admin to issue one from the Team page.',
    };
  }
  try {
    await requestPasswordReset(prisma, email, async (to, issued) => {
      // Every workspace's email goes out through the platform's sender.
      await sendEmail(prisma, platformOrganizationId(), {
        to: [to],
        ...passwordResetEmail({
          resetUrl: absoluteUrl(`/reset?code=${issued.code}`),
          host: appHost(),
        }),
      });
    });
  } catch (e) {
    // Delivery failed for an address that exists; the reply must not say so.
    logger.warn({ errorType: e instanceof Error ? e.name : typeof e }, 'reset email failed');
  }
  return { ok: true, message: FORGOT_MESSAGE };
}
