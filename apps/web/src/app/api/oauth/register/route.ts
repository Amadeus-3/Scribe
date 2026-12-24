import { McpAuthError, prisma, registerOAuthClient } from '@scribe/core';
import { appRegistrationRules, authLimiter } from '@/lib/auth-limits';
import { mcpCorsHeaders, tooManyOAuthRequests } from '@/lib/oauth-metadata';

export const dynamic = 'force-dynamic';

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: mcpCorsHeaders() });
}

export async function POST(request: Request): Promise<Response> {
  const waitMs = authLimiter.take(appRegistrationRules(request.headers));
  if (waitMs > 0) return tooManyOAuthRequests(waitMs);

  let body: unknown;
  try {
    body = await request.json();
  } catch {
    return Response.json(
      { error: 'invalid_request', error_description: 'Request body must be valid JSON.' },
      { status: 400, headers: mcpCorsHeaders() },
    );
  }

  try {
    const client = await registerOAuthClient(prisma, body);
    return Response.json(client, {
      status: 201,
      headers: {
        'Cache-Control': 'no-store',
        ...mcpCorsHeaders(),
      },
    });
  } catch (err) {
    if (err instanceof McpAuthError) {
      return Response.json(
        { error: err.code, error_description: err.message },
        { status: 400, headers: mcpCorsHeaders() },
      );
    }
    return Response.json(
      { error: 'server_error', error_description: 'Client registration failed.' },
      { status: 500, headers: mcpCorsHeaders() },
    );
  }
}
