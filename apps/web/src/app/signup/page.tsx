import Link from 'next/link';
import { redirect } from 'next/navigation';
import { prisma, needsSetup, platformEmailConfigured, PASSWORD_MIN_LENGTH } from '@scribe/core';
import { AuthShell } from '@/components/auth-shell';
import { ActionForm } from '@/components/action-form';
import { GoogleSignInButton, OrDivider } from '@/components/google-sign-in-button';
import { Field, inputClass } from '@/components/ui';
import { signUpAction } from '@/server/auth-actions';
import { googleSignInEnabled } from '@/lib/google-sign-in';

export const metadata = { title: 'Create an account — Scribe' };

// Reads the account count and the email settings, so it cannot be prerendered.
export const dynamic = 'force-dynamic';

export default async function SignUpPage() {
  // Until the operator has claimed the server, sign-up is refused anyway.
  if (await needsSetup(prisma)) redirect('/setup');
  // Decided up front so nobody fills in the form for nothing; the action checks again.
  const canEmail = await platformEmailConfigured(prisma);
  const withGoogle = googleSignInEnabled();

  return (
    <AuthShell
      title="Create your account"
      description="You get your own workspace and are its admin. Invite your team once you are in."
      footer={
        <Link href="/login" className="text-accent hover:underline">
          Already have an account? Sign in
        </Link>
      }
    >
      {withGoogle ? (
        <>
          <GoogleSignInButton callbackUrl="/" />
          {canEmail ? <OrDivider /> : null}
        </>
      ) : null}
      {canEmail ? (
        <ActionForm action={signUpAction} submitLabel="Create account" keepInput>
          <Field label="Name" name="name">
            <input
              id="name"
              name="name"
              type="text"
              required
              maxLength={80}
              autoComplete="name"
              className={inputClass}
            />
          </Field>
          <Field label="Email" name="email" hint="We send a link to confirm it.">
            <input
              id="email"
              name="email"
              type="email"
              required
              autoComplete="email"
              placeholder="you@company.com"
              className={inputClass}
            />
          </Field>
          <Field
            label="Password"
            name="password"
            hint={`At least ${PASSWORD_MIN_LENGTH} characters.`}
          >
            <input
              id="password"
              name="password"
              type="password"
              required
              minLength={PASSWORD_MIN_LENGTH}
              autoComplete="new-password"
              className={inputClass}
            />
          </Field>
          <Field label="Confirm password" name="confirmPassword">
            <input
              id="confirmPassword"
              name="confirmPassword"
              type="password"
              required
              autoComplete="new-password"
              className={inputClass}
            />
          </Field>
          <Field label="Workspace name" name="workspaceName" hint="You can change it later.">
            <input
              id="workspaceName"
              name="workspaceName"
              type="text"
              required
              maxLength={120}
              autoComplete="organization"
              placeholder="Your agency's name"
              className={inputClass}
            />
          </Field>
        </ActionForm>
      ) : (
        <p role="status" className="text-sm leading-6 text-muted">
          {withGoogle ? 'Sign-up with email' : 'Sign-up'} is not available on this server yet: it
          has no email delivery.
        </p>
      )}
    </AuthShell>
  );
}
