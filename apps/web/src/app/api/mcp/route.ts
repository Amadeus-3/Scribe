import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { authenticateMcpToken, createScribeMcpServer, getBrand, prisma } from '@scribe/core';
import { requestAssetWork } from '@/server/publish-events';
import { mcpCorsHeaders, resolveRequestBaseUrl } from '@/lib/oauth-metadata';

export const dynamic = 'force-dynamic';
export const runtime = 'nodejs';

function extractBearerToken(request: Request): string | null {
  const header = request.headers.get('authorization');
  if (!header) return null;
  const match = header.match(/^Bearer\s+(.+)$/i);
  return match?.[1]?.trim() ?? null;
}

function withCors(response: Response): Response {
  const headers = new Headers(response.headers);
  for (const [key, value] of Object.entries(mcpCorsHeaders())) {
    headers.set(key, value);
  }
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

async function handleMcpRequest(request: Request): Promise<Response> {
  const baseUrl = resolveRequestBaseUrl(request);
  const rawToken = extractBearerToken(request);
  const auth = await authenticateMcpToken(prisma, rawToken);

  if (!auth.ok) {
    return new Response(
      JSON.stringify({
        error: 'unauthorized',
        error_description: 'Valid Bearer token required.',
      }),
      {
        status: 401,
        headers: {
          'Content-Type': 'application/json',
          'WWW-Authenticate': `Bearer realm="scribe-mcp", resource_metadata="${baseUrl}/.well-known/oauth-protected-resource"`,
          ...mcpCorsHeaders(),
        },
      },
    );
  }

  const server = createScribeMcpServer(prisma, auth.actor, {
    appBaseUrl: baseUrl,
    requestAsset: async ({ assetId, brandId, mode }) => {
      const brand = await getBrand(prisma, auth.actor, brandId);
      if (!brand) return;
      await requestAssetWork({
        organizationId: brand.organizationId,
        brandId,
        assetId,
        mode,
      });
    },
  });
  const transport = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
  });

  await server.connect(transport);
  try {
    const response = await transport.handleRequest(request);
    return withCors(response);
  } finally {
    await server.close().catch(() => {});
  }
}

export async function OPTIONS(): Promise<Response> {
  return new Response(null, { status: 204, headers: mcpCorsHeaders() });
}

export async function POST(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function GET(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}

export async function DELETE(request: Request): Promise<Response> {
  return handleMcpRequest(request);
}
