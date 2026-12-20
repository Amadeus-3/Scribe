import Link from 'next/link';
import { redirect } from 'next/navigation';
import { McpAuthError, prisma, validateOAuthAuthorizeRequest } from '@scribe/core';
import { getActor } from '@/lib/session';
import { AuthShell } from '@/components/auth-shell';
import { CrossMark } from '@/components/brand';
import { OAuthConsentForm } from '@/components/oauth-consent-form';
import { Badge, buttonClass } from '@/components/ui';

export const metadata = { title: 'Authorize MCP Client — Scribe' };
export const dynamic = 'force-dynamic';

function firstString(value: string | string[] | undefined): string | undefined {
  return typeof value === 'string' ? value : Array.isArray(value) ? value[0] : undefined;
}

function serializeQuery(raw: Record<string, string | string[] | undefined>): string {
  const sp = new URLSearchParams();
  for (const [key, value] of Object.entries(raw)) {
    const first = firstString(value);
    if (first !== undefined) sp.set(key, first);
  }
  return sp.toString();
}

export default async function OAuthAuthorizePage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const rawParams = await searchParams;
  // A session without an organisation counts as signed out (see getActor).
  const actor = await getActor();

  if (!actor) {
    const qs = serializeQuery(rawParams);
    const returnTo = qs ? `/oauth/authorize?${qs}` : '/oauth/authorize';
    redirect(`/login?callbackUrl=${encodeURIComponent(returnTo)}`);
  }

  const normalized = {
    response_type: firstString(rawParams.response_type),
    client_id: firstString(rawParams.client_id),
    redirect_uri: firstString(rawParams.redirect_uri),
    code_challenge: firstString(rawParams.code_challenge),
    code_challenge_method: firstString(rawParams.code_challenge_method),
    state: firstString(rawParams.state),
    scope: firstString(rawParams.scope),
  };

  let client: { clientId: string; clientName: string };
  let params: Awaited<ReturnType<typeof validateOAuthAuthorizeRequest>>['params'];

  try {
    ({ client, params } = await validateOAuthAuthorizeRequest(prisma, normalized));
  } catch (err) {
    const message =
      err instanceof McpAuthError ? err.message : 'Invalid OAuth authorization request.';
    return (
      <AuthShell
        eyebrow="MCP client consent"
        title="Authorization error"
        description="This MCP connection request could not be verified."
        footer={
          <Link href="/" className="text-accent hover:underline">
            Back to dashboard
          </Link>
        }
      >
        <p
          role="alert"
          className="flex items-start gap-2 rounded-[4px] border border-danger bg-danger/8 px-3 py-2 text-[13px] text-fg"
        >
          <CrossMark size={10} color="#FF6B57" className="mt-1" />
          <span>{message}</span>
        </p>
      </AuthShell>
    );
  }

  const user = await prisma.user.findFirst({
    where: { id: actor.id, organizationId: actor.organizationId },
    select: { email: true, role: true, status: true },
  });

  if (!user || user.status !== 'ACTIVE') {
    return (
      <AuthShell eyebrow="MCP client consent" title="Account unavailable">
        <p className="text-sm text-muted">
          Your account must be active to authorize an MCP connection.
        </p>
        <div className="mt-4">
          <Link href="/login" className={buttonClass({ variant: 'secondary' })}>
            Sign in
          </Link>
        </div>
      </AuthShell>
    );
  }

  return (
    <AuthShell
      eyebrow="MCP client consent"
      title={`${client.clientName} wants access to Scribe`}
      footer={
        <span>
          Signed in as <span className="text-fg">{user.email}</span>{' '}
          <Badge tone="pill" className="ml-1">
            {user.role}
          </Badge>
        </span>
      }
    >
      <div className="rounded-[4px] border border-border bg-panel p-5">
        <ul className="grid gap-2.5 text-[13px] leading-[1.45] text-fg-soft">
          <li className="flex gap-2.5">
            <span className="font-mono text-accent">+</span>
            <span>Read articles, briefs, sites, style guides, and keywords</span>
          </li>
          <li className="flex gap-2.5">
            <span className="font-mono text-accent">+</span>
            <span>Queue keywords, run SEO scoring, and write or update drafts</span>
          </li>
          <li className="flex gap-2.5">
            <span className="font-mono text-danger">×</span>
            <span>
              <strong className="text-fg">Never</strong> approve or publish, manage credentials, or
              change team settings. Only a person can.
            </span>
          </li>
        </ul>

        <OAuthConsentForm clientName={client.clientName} params={params} />
      </div>
    </AuthShell>
  );
}
