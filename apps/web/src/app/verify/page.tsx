import Link from 'next/link';
import { AuthShell } from '@/components/auth-shell';
import { ActionForm } from '@/components/action-form';
import { Field, inputClass } from '@/components/ui';
import { confirmEmailAction } from '@/server/auth-actions';

export const metadata = { title: 'Confirm your email — Scribe' };

/**
 * Where the sign-up email's link lands. Opening it changes nothing: mail
 * scanners fetch links on their own, so the account is only confirmed by the
 * POST below, which also asks for the sign-up password (a link reaching
 * someone who did not sign up cannot switch the account on).
 */
export default async function VerifyEmailPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const params = await searchParams;
  const code = typeof params.code === 'string' ? params.code.trim() : '';

  if (!code) {
    return (
      <AuthShell
        title="Confirm your email"
        description="Open the link from the email we sent when you signed up. If it has expired, sign in with your email and password to get a new one."
        footer={
          <Link href="/login" className="text-accent hover:underline">
            Go to sign in
          </Link>
        }
      >
        {null}
      </AuthShell>
    );
  }

  return (
    <AuthShell
      title="Confirm your email"
      description="Enter the password you chose when you signed up. Then you are signed in."
      footer={
        <Link href="/login" className="text-accent hover:underline">
          Back to sign in
        </Link>
      }
    >
      <ActionForm
        action={confirmEmailAction}
        submitLabel="Confirm and sign in"
        pendingLabel="Confirming…"
      >
        <input type="hidden" name="code" value={code} />
        <Field label="Password" name="password">
          <input
            id="password"
            name="password"
            type="password"
            required
            autoComplete="current-password"
            className={inputClass}
          />
        </Field>
      </ActionForm>
    </AuthShell>
  );
}
