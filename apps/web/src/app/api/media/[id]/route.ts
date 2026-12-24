import { NextResponse, type NextRequest } from 'next/server';
import {
  AuthorizationError,
  CrossTenantAccessError,
  authorize,
  createMediaStorageFromEnv,
  getMediaFile,
  getMediaFileBytes,
  prisma,
  scopeFor,
} from '@scribe/core';
import { getActor } from '@/lib/session';
import { isActiveDocument, serveBytes } from '@/lib/serve-bytes';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const actor = await getActor();
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  // Not narrowed to the brand picked in the sidebar: pages can show any brand of
  // the organisation, and their pictures have to load too.
  const scope = scopeFor(actor);
  const storage = createMediaStorageFromEnv();

  try {
    authorize(actor, 'media.read', scope);

    if (storage.mode === 'presigned' && storage.getPresignedUrl) {
      const meta = await getMediaFile(prisma, actor, id, scope);
      if (!meta) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
      // The storage host would send an SVG without the headers that disarm it.
      if (!isActiveDocument(meta.mimeType)) {
        const presignedUrl = storage.getPresignedUrl(meta.storageKey, { expiresSeconds: 300 });
        return NextResponse.redirect(presignedUrl, 302);
      }
    }

    const { file, body } = await getMediaFileBytes(prisma, storage, actor, id, scope);
    return serveBytes(request, body, file.mimeType);
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    if (err instanceof CrossTenantAccessError) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
}
