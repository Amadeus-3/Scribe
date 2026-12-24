import { exchangeOAuthAuthorizationCode, McpAuthError, prisma } from '@scribe/core';
import { authLimiter, tokenExchangeRules } from '@/lib/auth-limits';
import { mcpCorsHeaders, tooManyOAuthRequests } from '@/lib/oauth-metadata';

export const dynamic = 'force-dynamic';

async function parseTokenRequestBody(request: Request): Promise<Record<string, unknown>> {
  const contentType = request.headers.get('content-type') ?? '';
  if (contentType.includes('application/json')) {
    const json: unknown = await request.json();
    if (!json || typeof json !== 'object' || Array.isArray(json)) {
      throw new McpAuthError('Token request body must be a JSON object.', 'invalid_request');
    }
    return json as Record<string, unknown>;
  }

  const text = await request.text();
  const params = new URLSearchParams(text);
  return Object.fromEntries(params.entries());
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: mcpCorsHeaders() });
}

export async function POST(request: Request): Promise<Response> {
  const rules = tokenExchangeRules(request.headers);
  const waitMs = authLimiter.take(rules);
  if (waitMs > 0) return tooManyOAuthRequests(waitMs);

  try {
    const body = await parseTokenRequestBody(request);
    const tokenResponse = await exchangeOAuthAuthorizationCode(prisma, body);
    authLimiter.refund(rules);
    return Response.json(tokenResponse, {
      status: 200,
      headers: {
        'Cache-Control': 'no-store',
        Pragma: 'no-cache',
        ...mcpCorsHeaders(),
      },
    });
  } catch (err) {
    if (err instanceof McpAuthError) {
      return Response.json(
        { error: err.code, error_description: err.message },
        {
          status: 400,
          headers: {
            'Cache-Control': 'no-store',
            ...mcpCorsHeaders(),
          },
        },
      );
    }
    return Response.json(
      { error: 'invalid_request', error_description: 'Token exchange failed.' },
      { status: 400, headers: mcpCorsHeaders() },
    );
  }
}
