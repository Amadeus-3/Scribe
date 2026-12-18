import { NextResponse, type NextRequest } from 'next/server';
import { createMediaStorageFromEnv, getClientShareMedia, logger, prisma } from '@scribe/core';
import { serveBytes } from '@/lib/serve-bytes';

/** A finished file, for someone holding a client approval link. */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string; id: string }> },
) {
  const { token, id } = await context.params;
  try {
    const media = await getClientShareMedia(prisma, createMediaStorageFromEnv(), token, id);
    if (!media) return NextResponse.json({ error: 'Not found' }, { status: 404 });
    // Not cached: turning a link off has to work right away.
    return serveBytes(request, media.body, media.file.mimeType, 'private, no-store');
  } catch (err) {
    logger.error(
      { mediaFileId: id, errorType: err instanceof Error ? err.name : typeof err },
      'client link media failed',
    );
    return NextResponse.json({ error: 'File unavailable' }, { status: 500 });
  }
}
