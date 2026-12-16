import { NextResponse } from 'next/server';
import { getArticlePublishStatus, logger, prisma } from '@scribe/core';
import { getActor } from '@/lib/session';

/** Polled by the dashboard while an approved article is on its way to the CMS. */
export async function GET(_request: Request, context: { params: Promise<{ id: string }> }) {
  const actor = await getActor();
  if (!actor) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const { id } = await context.params;
  try {
    const status = await getArticlePublishStatus(prisma, actor, id);
    if (!status) {
      return NextResponse.json({ error: 'Not found' }, { status: 404 });
    }
    return NextResponse.json(status, { headers: { 'Cache-Control': 'no-store' } });
  } catch (err) {
    logger.error(
      { articleId: id, errorType: err instanceof Error ? err.name : typeof err },
      'publish status lookup failed',
    );
    return NextResponse.json({ error: 'Status unavailable' }, { status: 500 });
  }
}
