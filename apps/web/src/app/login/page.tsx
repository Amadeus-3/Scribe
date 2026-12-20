import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma, needsSetup } from '@scribe/core';
import { AuthShell } from '@/components/auth-shell';
import { CrossMark } from '@/components/brand';
import { GoogleSignInButton, OrDivider } from '@/components/google-sign-in-button';
import { LoginForm } from '@/components/login-form';
import { Field, buttonClass, inputClass } from '@/components/ui';
import { safeRedirectPath } from '@/lib/app-url';
import { googleSignInEnabled, signInErrorMessage } from '@/lib/google-sign-in';

export const metadata = { title: 'Sign in — Scribe' };

// Reads the user count, so it cannot be prerendered at build time.
export const dynamic = 'force-dynamic';

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  // An empty instance has nobody to sign in; it needs its first admin.
  if (await needsSetup(prisma)) redirect('/setup');
  const params = await searchParams;
  const callbackUrl = safeRedirectPath(params.callbackUrl);
  // Auth.js lands here with ?error= when a session is rejected mid-flight or
  // a Google sign-in is refused.
  const authError = typeof params.error === 'string' ? signInErrorMessage(params.error) : null;
  const withGoogle = googleSignInEnabled();

  return (
    <AuthShell
      title="Sign in"
      description="Welcome back. Sign in to your workspace."
      footer={
        <div className="grid gap-3 pt-1">
          <Link
            href="/signup"
            className={buttonClass({
              variant: 'secondary',
              className: 'w-full bg-transparent no-underline',
            })}
          >
            New to Scribe? Create an account
          </Link>
          <Link
            href="/join"
            className="inline-flex min-h-11 items-center justify-center font-medium text-accent no-underline hover:text-fg"
          >
            Have an invite code? Join with it
          </Link>
        </div>
      }
    >
      {authError ? (
        <p
          role="alert"
          className="flex items-center gap-2 rounded-[4px] border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg"
        >
          <CrossMark size={10} color="#FF6B57" />
          <span>{authError}</span>
        </p>
      ) : null}
      {withGoogle ? (
        <>
          <GoogleSignInButton callbackUrl={callbackUrl} />
          <OrDivider />
        </>
      ) : null}
      <LoginForm>
        <input type="hidden" name="callbackUrl" value={callbackUrl} />
        <Field label="Email" name="email">
          <input
            id="email"
            name="email"
            type="email"
            required
            autoComplete="email"
            placeholder="you@company.com"
            className={`${inputClass} h-[46px] bg-panel text-[15px]`}
          />
        </Field>
        <div className="grid gap-0.5">
          <Field label="Password" name="password">
            <input
              id="password"
              name="password"
              type="password"
              required
              autoComplete="current-password"
              className={`${inputClass} h-[46px] bg-panel text-[15px]`}
            />
          </Field>
          <Link
            href="/forgot"
            className="inline-flex min-h-11 items-center justify-self-end text-[13px] font-medium text-accent no-underline hover:text-fg"
          >
            Forgot your password?
          </Link>
        </div>
      </LoginForm>
    </AuthShell>
  );
}
