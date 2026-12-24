import { NextResponse, type NextRequest } from 'next/server';
import {
  AuthorizationError,
  CrossTenantAccessError,
  authorize,
  buildAssetExportBundle,
  contentDisposition,
  createMediaStorageFromEnv,
  prisma,
} from '@scribe/core';
import { getActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';

export async function GET(request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const actor = await getActor();
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  const profileId = request.nextUrl.searchParams.get('profile') ?? undefined;
  const { scope } = await getActiveBrandContext(actor);

  try {
    authorize(actor, 'asset.export', scope);
    const storage = createMediaStorageFromEnv();
    const result = await buildAssetExportBundle(prisma, storage, actor, id, {
      profileId,
      scope,
    });

    return new NextResponse(new Uint8Array(result.bytes), {
      status: 200,
      headers: {
        'Content-Type': result.mimeType,
        'Content-Disposition': contentDisposition(result.filename),
        'X-Scribe-Export-Clean': result.isClean ? 'true' : 'false',
        'X-Content-Type-Options': 'nosniff',
        'Cache-Control': 'no-store',
      },
    });
  } catch (err) {
    if (err instanceof AuthorizationError) {
      return NextResponse.json({ error: 'Forbidden' }, { status: 403 });
    }
    if (err instanceof CrossTenantAccessError) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    if (err instanceof Error && err.message === 'Asset not found.') {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json({ error: 'Export failed' }, { status: 500 });
  }
}
