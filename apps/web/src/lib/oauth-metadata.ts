import { getEnv } from '@scribe/core';
import { tooManyAttempts } from './auth-limits';

const SAFE_HOST_RE = /^[a-zA-Z0-9.-]+(:\d{1,5})?$/;

/**
 * Determine the public origin for OAuth/MCP discovery metadata, honoring
 * reverse-proxy headers (`x-forwarded-host`, `x-forwarded-proto`) when valid
 * and falling back to `APP_BASE_URL`.
 */
export function resolveRequestBaseUrl(request: Request): string {
  const forwardedHost = request.headers.get('x-forwarded-host')?.split(',')[0]?.trim();
  const host = forwardedHost || request.headers.get('host')?.trim();

  if (host && SAFE_HOST_RE.test(host)) {
    const rawProto = request.headers.get('x-forwarded-proto')?.split(',')[0]?.trim();
    const fallbackProto = new URL(request.url).protocol.replace(':', '');
    const proto = rawProto === 'http' || rawProto === 'https' ? rawProto : fallbackProto;
    return `${proto}://${host}`;
  }

  return getEnv().APP_BASE_URL.replace(/\/$/, '');
}

export function mcpCorsHeaders(): Record<string, string> {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, DELETE, OPTIONS',
    'Access-Control-Allow-Headers':
      'Authorization, Content-Type, Accept, Mcp-Session-Id, MCP-Protocol-Version',
    'Access-Control-Expose-Headers': 'Mcp-Session-Id',
  };
}

/** Answer of the public OAuth endpoints to an address that has tried too often. */
export function tooManyOAuthRequests(waitMs: number): Response {
  return Response.json(
    { error: 'temporarily_unavailable', error_description: tooManyAttempts(waitMs) },
    {
      status: 429,
      headers: {
        'Cache-Control': 'no-store',
        'Retry-After': String(Math.ceil(waitMs / 1000)),
        ...mcpCorsHeaders(),
      },
    },
  );
}

export function buildProtectedResourceMetadata(baseUrl: string) {
  return {
    resource: `${baseUrl}/api/mcp`,
    authorization_servers: [baseUrl],
    bearer_methods_supported: ['header'],
    scopes_supported: ['scribe:write'],
  };
}

export function buildAuthorizationServerMetadata(baseUrl: string) {
  return {
    issuer: baseUrl,
    authorization_endpoint: `${baseUrl}/oauth/authorize`,
    token_endpoint: `${baseUrl}/api/oauth/token`,
    registration_endpoint: `${baseUrl}/api/oauth/register`,
    response_types_supported: ['code'],
    grant_types_supported: ['authorization_code'],
    token_endpoint_auth_methods_supported: ['none'],
    code_challenge_methods_supported: ['S256'],
    scopes_supported: ['scribe:write'],
  };
}
