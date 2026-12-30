import { NextResponse, type NextRequest } from 'next/server';
import { loadGoogleFontFile } from '@scribe/core';
import { getActor } from '@/lib/session';

/** Only the shape Google's own stylesheets use, so nothing else can be asked for. */
const FONT_PATH = /^s(?:\/[\w-]+)+\.woff2$/;

/** One font file named in the stylesheet from `/api/fonts/css`. */
export async function GET(_request: NextRequest, context: { params: Promise<{ path: string[] }> }) {
  if (!(await getActor())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const path = (await context.params).path.join('/');
  if (!FONT_PATH.test(path)) {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
  try {
    const bytes = await loadGoogleFontFile(`https://fonts.gstatic.com/${path}`);
    return new NextResponse(new Uint8Array(bytes), {
      headers: {
        'Content-Type': 'font/woff2',
        'X-Content-Type-Options': 'nosniff',
        // The address holds the version of the font, so a file never changes.
        'Cache-Control': 'private, max-age=31536000, immutable',
      },
    });
  } catch {
    return NextResponse.json({ error: 'Not found' }, { status: 404 });
  }
}
