import { NextResponse, type NextRequest } from 'next/server';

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
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start < 0 ||
    end >= totalBytes ||
    start > end
  ) {
    return null;
  }
  return { start, end };
}

/**
 * An SVG opened in a tab is a page that can run script with the viewer's
 * session. Sent like this it can only be shown by an `<img>` or downloaded,
 * even if something got past the sanitizer or was stored before it was fixed.
 */
const ACTIVE_DOCUMENT = /svg|xml|html/i;
const INERT_HEADERS = {
  'Content-Disposition': 'attachment',
  'Content-Security-Policy':
    "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:",
};

/** True for files a browser would run as a page, which must be sent by us and not by a redirect. */
export function isActiveDocument(mimeType: string): boolean {
  return ACTIVE_DOCUMENT.test(mimeType);
}

/** Send a stored file, honouring range requests so browsers can seek in videos. */
export function serveBytes(
  request: NextRequest,
  body: Buffer,
  mimeType: string,
  cacheControl = 'private, max-age=3600',
): NextResponse {
  const headers: Record<string, string> = {
    'Content-Type': mimeType,
    'Accept-Ranges': 'bytes',
    'X-Content-Type-Options': 'nosniff',
    'Cache-Control': cacheControl,
    ...(isActiveDocument(mimeType) ? INERT_HEADERS : {}),
  };

  const rangeHeader = request.headers.get('range');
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
        ...headers,
        'Content-Length': String(slice.byteLength),
        'Content-Range': `bytes ${range.start}-${range.end}/${body.byteLength}`,
      },
    });
  }

  return new NextResponse(new Uint8Array(body), {
    status: 200,
    headers: { ...headers, 'Content-Length': String(body.byteLength) },
  });
}
