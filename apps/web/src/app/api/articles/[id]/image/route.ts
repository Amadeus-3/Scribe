import { NextResponse, type NextRequest } from 'next/server';
import {
  AuthorizationError,
  CrossTenantAccessError,
  getArticleImageFile,
  logger,
  prisma,
} from '@scribe/core';
import { getActor } from '@/lib/session';

/** An article's hero image, or one in-body image with `?image=<id>`. */
export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const actor = await getActor();
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;
  const { searchParams } = request.nextUrl;
  try {
    const file = await getArticleImageFile(
      prisma,
      actor,
      id,
      searchParams.get('image') ?? undefined,
    );
    if (!file) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return new NextResponse(new Uint8Array(file.body), {
      headers: {
        'Content-Type': file.mimeType,
        'Content-Length': String(file.body.byteLength),
        'X-Content-Type-Options': 'nosniff',
        // Only an address naming these exact bytes may be kept: an open page can
        // still hold the address of an image that has since been replaced.
        'Cache-Control':
          searchParams.get('v') === file.version
            ? 'private, max-age=31536000, immutable'
            : 'private, no-store',
      },
    });
  } catch (err) {
    // Another organisation's article is answered exactly like a missing one.
    if (err instanceof CrossTenantAccessError) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    logger.error(
      { articleId: id, errorType: err instanceof Error ? err.name : typeof err },
      'article image lookup failed',
    );
    return NextResponse.json({ error: 'Image unavailable' }, { status: 500 });
  }
}
