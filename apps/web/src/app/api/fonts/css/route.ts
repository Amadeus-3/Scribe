import { NextResponse, type NextRequest } from 'next/server';
import { z } from 'zod';
import { loadGoogleFontCss } from '@scribe/core';
import { getActor } from '@/lib/session';

const FamilySchema = z.string().regex(/^[\p{L}\p{N}][\p{L}\p{N} _'.-]{0,79}$/u);
const MAX_FAMILIES = 6;

/** The stylesheet for the fonts of a design preview, with every file served by us. */
export async function GET(request: NextRequest) {
  if (!(await getActor())) {
    return NextResponse.json({ error: 'Unauthorized' }, { status: 401 });
  }
  const families = request.nextUrl.searchParams
    .getAll('family')
    .filter((family) => FamilySchema.safeParse(family).success)
    .slice(0, MAX_FAMILIES);
  if (families.length === 0) {
    return NextResponse.json({ error: 'Name at least one font.' }, { status: 400 });
  }

  // A font Google does not have is left out: the preview then falls back, as the final image does.
  const sheets = await Promise.all(
    families.map((family) => loadGoogleFontCss(family).catch(() => null)),
  );
  const css = sheets
    .filter((sheet) => sheet !== null)
    .join('\n')
    .replaceAll('https://fonts.gstatic.com/', '/api/fonts/file/')
    // Show the text at once and swap the font in, instead of hiding it meanwhile.
    .replaceAll('font-display: block', 'font-display: swap');

  return new NextResponse(css, {
    headers: {
      'Content-Type': 'text/css; charset=utf-8',
      'X-Content-Type-Options': 'nosniff',
      'Cache-Control': sheets.includes(null) ? 'no-store' : 'private, max-age=86400',
    },
  });
}
