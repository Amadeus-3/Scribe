import {
  buildAuthorizationServerMetadata,
  mcpCorsHeaders,
  resolveRequestBaseUrl,
} from '@/lib/oauth-metadata';

export const dynamic = 'force-dynamic';

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: mcpCorsHeaders() });
}

export async function GET(request: Request): Promise<Response> {
  const baseUrl = resolveRequestBaseUrl(request);
  return Response.json(buildAuthorizationServerMetadata(baseUrl), {
    headers: {
      'Cache-Control': 'no-store',
      ...mcpCorsHeaders(),
    },
  });
}
