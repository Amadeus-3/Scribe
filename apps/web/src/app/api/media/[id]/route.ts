import { NextResponse, type NextRequest } from 'next/server';
import {
  AuthorizationError,
  CrossTenantAccessError,
  authorize,
  createMediaStorageFromEnv,
  getMediaFile,
  getMediaFileBytes,
  prisma,
} from '@scribe/core';
import { getActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';

function parseByteRange(header: string, totalBytes: number): { start: number; end: number } | null {
  const match = header.match(/^bytes=(\d*)-(\d*)$/);
  if (!match) return null;
  const rawStart = match[1];
  const rawEnd = match[2];
  if (!rawStart && !rawEnd) return null;

  let start = rawStart ? Number.parseInt(rawStart, 10) : 0;
  let end = rawEnd ? Number.parseInt(rawEnd, 10) : totalBytes - 1;
  if (!rawStart && rawEnd) {
    const suffixLength = Number.parseInt(rawEnd, 10);
    start = Math.max(0, totalBytes - suffixLength);
    end = totalBytes - 1;
  }
  if (!Number.isFinite(start) || !Number.isFinite(end) || start < 0 || end >= totalBytes || start > end) {
    return null;
  }
  return { start, end };
}

export async function GET(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  const actor = await getActor();
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  const { scope } = await getActiveBrandContext(actor);
  const storage = createMediaStorageFromEnv();

  try {
    authorize(actor, 'media.read', scope);

    if (storage.mode === 'presigned' && storage.getPresignedUrl) {
      const meta = await getMediaFile(prisma, actor, id, scope);
      if (!meta) {
        return NextResponse.json({ error: 'Not found' }, { status: 404 });
      }
      const presignedUrl = storage.getPresignedUrl(meta.storageKey, { expiresSeconds: 300 });
      return NextResponse.redirect(presignedUrl, 302);
    }

    const { file, body } = await getMediaFileBytes(prisma, storage, actor, id, scope);
    const rangeHeader = request.headers.get('range');
    const baseHeaders: Record<string, string> = {
      'Content-Type': file.mimeType,
      'Accept-Ranges': 'bytes',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': 'private, max-age=3600',
    };

    if (rangeHeader && body.byteLength > 0) {
      const range = parseByteRange(rangeHeader, body.byteLength);
      if (!range) {
        return new NextResponse(null, {
          status: 416,
          headers: { 'Content-Range': `bytes */${body.byteLength}` },
        });
      }
      const slice = body.subarray(range.start, range.end + 1);
      return new NextResponse(new Uint8Array(slice), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Length': String(slice.byteLength),
          'Content-Range': `bytes ${range.start}-${range.end}/${body.byteLength}`,
        },
      });
    }

    return new NextResponse(new Uint8Array(body), {
      status: 200,
      headers: {
        ...baseHeaders,
        'Content-Length': String(body.byteLength),
      },
    });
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
