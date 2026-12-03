import Link from 'next/link';
import { redirect } from 'next/navigation';
import { McpAuthError, prisma, validateOAuthAuthorizeRequest } from '@scribe/core';
import { auth } from '@/auth';
import { AuthShell } from '@/components/auth-shell';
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
  const session = await auth();

  if (!session?.user?.id) {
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
        title="Authorization error"
        description="This MCP connection request could not be verified."
        footer={
          <Link href="/" className="text-accent hover:underline">
            Back to dashboard
          </Link>
        }
      >
        <p className="rounded-md border border-danger/30 bg-danger/10 px-3 py-2 text-xs text-danger">
          {message}
        </p>
      </AuthShell>
    );
  }

  const user = await prisma.user.findUnique({
    where: { id: session.user.id },
    select: { email: true, role: true, status: true },
  });

  if (!user || user.status !== 'ACTIVE') {
    return (
      <AuthShell title="Account unavailable">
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
      title="Connect MCP client"
      description={`${client.clientName} wants to connect to your Scribe workspace.`}
      footer={
        <span>
          Signed in as <span className="text-fg">{user.email}</span> ({user.role})
        </span>
      }
    >
      <div className="grid gap-3 text-xs leading-5 text-muted">
        <div className="flex items-center justify-between gap-2 rounded-md border border-border bg-panel-2 px-3 py-2">
          <span className="font-medium text-fg">{client.clientName}</span>
          <Badge tone="ok">{user.role}</Badge>
        </div>

        <div>
          <div className="font-medium text-fg">This connection will be able to:</div>
          <ul className="mt-1 list-disc space-y-1 pl-4">
            <li>Read sites, style guides, keywords, and article drafts.</li>
            <li>Queue keywords and run Scribe’s SEO scorer.</li>
            <li>Save and update article drafts in PENDING_REVIEW.</li>
          </ul>
        </div>

        <div className="rounded-md border border-accent/30 bg-accent/10 px-3 py-2 text-fg">
          <span className="font-medium">Human gate enforced:</span> MCP clients cannot approve or
          publish articles, manage credentials, or change team settings.
        </div>
      </div>

      <OAuthConsentForm clientName={client.clientName} params={params} />
    </AuthShell>
  );
}
