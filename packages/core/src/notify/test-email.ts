import type { PrismaClient } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { scopeFor } from '../tenancy/scope';
import { EmailConfigError, resolveEmailConfig } from './email-config';
import { sendEmailWith, type TransportFactory } from './mailer';

/**
 * "Send test email" on Settings > Email: delivers to the acting admin's own
 * address so no arbitrary recipient can be entered, and reports which source
 * (dashboard or env) was used.
 */
export async function sendTestEmail(
  db: PrismaClient,
  actor: Actor,
  appBaseUrl: string,
  createTransport?: TransportFactory,
): Promise<{ to: string; source: 'stored' | 'env' }> {
  const scope = scopeFor(actor);
  authorize(actor, 'settings.update', scope);
  // Only the acting admin's own address, and only as a member of the
  // organisation whose email settings are being tested.
  const user = await db.user.findFirst({
    where: { id: actor.id, organizationId: scope.organizationId },
    select: { email: true },
  });
  if (!user?.email) throw new EmailConfigError('Your account has no email address to send to.');
  const resolved = await resolveEmailConfig(db, scope.organizationId);
  if (!resolved) {
    throw new EmailConfigError(
      'Save an SMTP URL and From address first (or set EMAIL_SERVER / EMAIL_FROM).',
    );
  }
  await sendEmailWith(
    resolved.config,
    {
      to: [user.email],
      subject: 'Plurafold test email',
      text: `Email delivery from ${appBaseUrl} works. Source: ${resolved.source}.`,
      html: `<p>Email delivery from <a href="${appBaseUrl}">${appBaseUrl}</a> works.</p><p>Source: ${resolved.source}.</p>`,
    },
    createTransport,
  );
  return { to: user.email, source: resolved.source };
}
