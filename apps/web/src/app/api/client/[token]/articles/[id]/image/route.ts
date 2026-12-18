import { NextResponse, type NextRequest } from 'next/server';
import { getClientShareArticleImage, logger, prisma } from '@scribe/core';
import { serveBytes } from '@/lib/serve-bytes';

/** An article's main image, for someone holding a client approval link. */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string; id: string }> },
) {
  const { token, id } = await context.params;
  try {
    const image = await getClientShareArticleImage(prisma, token, id);
    if (!image) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    return serveBytes(request, image.body, image.mimeType, 'private, no-store');
  } catch (err) {
    logger.error(
      { articleId: id, errorType: err instanceof Error ? err.name : typeof err },
      'client link article image failed',
    );
    return NextResponse.json({ error: 'Image unavailable' }, { status: 500 });
  }
}
