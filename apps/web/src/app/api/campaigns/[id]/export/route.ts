import { NextResponse, type NextRequest } from 'next/server';
import {
  AuthorizationError,
  CrossTenantAccessError,
  authorize,
  buildCampaignExportBundle,
  contentDisposition,
  createMediaStorageFromEnv,
  getCampaign,
  prisma,
} from '@scribe/core';
import { getActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';

export async function GET(_request: NextRequest, context: { params: Promise<{ id: string }> }) {
  const actor = await getActor();
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }

  const { id } = await context.params;
  const { scope } = await getActiveBrandContext(actor);

  try {
    authorize(actor, 'asset.export', scope);
    const campaign = await getCampaign(prisma, actor, id, scope);
    if (!campaign) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    const storage = createMediaStorageFromEnv();
    const bundle = await buildCampaignExportBundle(
      prisma,
      storage,
      actor,
      campaign.title,
      campaign.assets.map((a) => a.id),
      scope,
    );

    return new NextResponse(new Uint8Array(bundle.bytes), {
      status: 200,
      headers: {
        'Content-Type': 'application/zip',
        'Content-Disposition': contentDisposition(bundle.filename),
        'X-Scribe-Clean-Assets': String(bundle.cleanAssetCount),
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
    return NextResponse.json({ error: 'Campaign export failed' }, { status: 500 });
  }
}
