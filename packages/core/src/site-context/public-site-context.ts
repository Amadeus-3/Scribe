import { Buffer } from 'node:buffer';
import { lookup as defaultLookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { z } from 'zod';

interface HttpResponseLike {
  ok: boolean;
  status: number;
  statusText: string;
  headers?: {
    get(name: string): string | null;
  };
  body?: ReadableStream<Uint8Array> | null;
  text(): Promise<string>;
}

type FetchLike = (
  url: string,
  init?: {
    headers?: Record<string, string>;
    redirect?: 'follow' | 'manual' | 'error';
    signal?: AbortSignal;
  },
) => Promise<HttpResponseLike>;

type ResolveHost = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

export interface PublicSiteContextPage {
  url: string;
  text: string;
}

export interface PublicSiteContext {
  baseUrl: string;
  pages: PublicSiteContextPage[];
  combinedText: string;
}

export interface FetchPublicUrlOptions {
  url: string;
  fetchFn?: FetchLike;
  resolveHost?: ResolveHost;
  headers?: Record<string, string>;
  timeoutMs?: number;
  maxRedirects?: number;
  maxBytes?: number;
  allowedContentTypes?: readonly string[];
}

export interface FetchPublicUrlResult {
  finalUrl: string;
  status: number;
  contentType: string;
  bytes: Buffer;
  text: string;
}

const DEFAULT_PATHS = ['/', '/about', '/about-us', '/blog', '/contact'];
const MAX_PAGE_CHARS = 12_000;
const MAX_COMBINED_CHARS = 28_000;
const DEFAULT_MAX_BYTES = 1_048_576; // 1 MiB
const DEFAULT_MAX_REDIRECTS = 3;

const PublicUrlSchema = z.string().url();

function parseIPv4Octets(address: string): [number, number, number, number] | null {
  const parts = address.split('.').map((part) => Number(part));
  if (
    parts.length !== 4 ||
    parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)
  ) {
    return null;
  }
  return [parts[0]!, parts[1]!, parts[2]!, parts[3]!];
}

function isPrivateIPv4Octets(octets: [number, number, number, number]): boolean {
  const [a, b, c] = octets;
  return (
    a === 0 ||
    a === 10 ||
    (a === 100 && b >= 64 && b <= 127) || // CGNAT 100.64.0.0/10
    a === 127 ||
    (a === 169 && b === 254) || // Link-local / metadata 169.254.0.0/16
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 0 && c === 0) || // IETF protocol assignments 192.0.0.0/24
    (a === 192 && b === 0 && c === 2) || // TEST-NET-1
    (a === 192 && b === 168) ||
    (a === 198 && (b === 18 || b === 19)) || // Benchmarking 198.18.0.0/15
    (a === 198 && b === 51 && c === 100) || // TEST-NET-2
    (a === 203 && b === 0 && c === 113) || // TEST-NET-3
    a >= 224 // Multicast (224/4) and reserved (240/4)
  );
}

function isPrivateIPv4(address: string): boolean {
  const octets = parseIPv4Octets(address);
  return octets === null ? true : isPrivateIPv4Octets(octets);
}

function expandIPv6Groups(address: string): number[] | null {
  if (address.includes('%')) return null;
  const lower = address.toLowerCase();
  const doubleColonParts = lower.split('::');
  if (doubleColonParts.length > 2) return null;

  const parseSegmentList = (raw: string, allowTrailingIPv4: boolean): number[] | null => {
    if (!raw) return [];
    const tokens = raw.split(':');
    const out: number[] = [];
    for (let i = 0; i < tokens.length; i += 1) {
      const token = tokens[i]!;
      if (allowTrailingIPv4 && i === tokens.length - 1 && token.includes('.')) {
        const octets = parseIPv4Octets(token);
        if (!octets) return null;
        out.push((octets[0] << 8) | octets[1], (octets[2] << 8) | octets[3]);
      } else {
        if (!/^[0-9a-f]{1,4}$/.test(token)) return null;
        out.push(Number.parseInt(token, 16));
      }
    }
    return out;
  };

  if (doubleColonParts.length === 1) {
    const groups = parseSegmentList(doubleColonParts[0]!, true);
    return groups && groups.length === 8 ? groups : null;
  }

  const head = parseSegmentList(doubleColonParts[0]!, false);
  const tail = parseSegmentList(doubleColonParts[1]!, true);
  if (!head || !tail) return null;
  const missing = 8 - head.length - tail.length;
  if (missing < 1) return null;
  return [...head, ...Array<number>(missing).fill(0), ...tail];
}

function isPrivateIPv6(address: string): boolean {
  const groups = expandIPv6Groups(address);
  if (!groups) return true;

  const g0 = groups[0]!;
  const g1 = groups[1]!;
  const g2 = groups[2]!;
  const g3 = groups[3]!;
  const g4 = groups[4]!;
  const g5 = groups[5]!;
  const g6 = groups[6]!;
  const g7 = groups[7]!;

  // ::/96 (covers :: unspecified, ::1 loopback, and deprecated ::a.b.c.d IPv4-compatible)
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) {
    return true;
  }
  // fc00::/7 unique local
  if ((g0 & 0xfe00) === 0xfc00) {
    return true;
  }
  // fe80::/10 link-local
  if ((g0 & 0xffc0) === 0xfe80) {
    return true;
  }
  // ff00::/8 multicast
  if ((g0 & 0xff00) === 0xff00) {
    return true;
  }
  // 64:ff9b::/96 and 64:ff9b:1::/48 NAT64
  if (g0 === 0x0064 && g1 === 0xff9b && ((g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0) || g2 === 1)) {
    return true;
  }
  // ::ffff:0:0/96 IPv4-mapped IPv6 — check embedded IPv4 address
  if (g0 === 0 && g1 === 0 && g2 === 0 && g3 === 0 && g4 === 0 && g5 === 0xffff) {
    return isPrivateIPv4Octets([(g6 >> 8) & 0xff, g6 & 0xff, (g7 >> 8) & 0xff, g7 & 0xff]);
  }
  return false;
}

function stripIpv6Brackets(hostname: string): string {
  const lower = hostname.toLowerCase();
  if (lower.startsWith('[') && lower.endsWith(']')) {
    return lower.slice(1, -1);
  }
  return lower;
}

function isPrivateAddress(address: string): boolean {
  const clean = stripIpv6Brackets(address);
  if (clean.includes('%')) return true;
  const family = isIP(clean);
  if (family === 4) return isPrivateIPv4(clean);
  if (family === 6) return isPrivateIPv6(clean);
  return true;
}

export async function assertPublicHttpUrl(
  rawUrl: string,
  resolveHost: ResolveHost = async (hostname) => {
    const result = await defaultLookup(hostname, { all: true });
    return result.map(({ address, family }) => ({ address, family }));
  },
): Promise<URL> {
  const parsed = new URL(PublicUrlSchema.parse(rawUrl));
  if (parsed.protocol !== 'https:' && parsed.protocol !== 'http:') {
    throw new Error('Only HTTP and HTTPS site URLs can be analyzed.');
  }

  const hostname = stripIpv6Brackets(parsed.hostname);
  if (hostname.includes('%')) {
    throw new Error('Private or local network URLs cannot be analyzed.');
  }
  if (hostname === 'localhost' || hostname.endsWith('.localhost')) {
    throw new Error('Localhost URLs cannot be analyzed as public site context.');
  }

  const literalFamily = isIP(hostname);
  const addresses =
    literalFamily === 0
      ? await resolveHost(hostname)
      : [{ address: hostname, family: literalFamily }];
  if (addresses.length === 0 || addresses.some(({ address }) => isPrivateAddress(address))) {
    throw new Error('Private or local network URLs cannot be analyzed.');
  }

  return parsed;
}

function buildCandidateUrls(baseUrl: URL, paths = DEFAULT_PATHS): string[] {
  const urls = new Set<string>();
  for (const path of paths) {
    const url = new URL(path, baseUrl);
    urls.add(url.toString());
  }
  return [...urls];
}

export function extractReadableTextFromHtml(html: string): string {
  return html
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<noscript[\s\S]*?<\/noscript>/gi, ' ')
    .replace(/<!--[\s\S]*?-->/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/\s+/g, ' ')
    .trim();
}

async function readResponseCapped(response: HttpResponseLike, maxBytes: number): Promise<Buffer> {
  const rawLength = response.headers?.get('content-length');
  if (rawLength) {
    const contentLength = Number(rawLength);
    if (Number.isFinite(contentLength) && contentLength > maxBytes) {
      await response.body?.cancel?.().catch(() => {});
      throw new Error('Response exceeds maximum allowed size.');
    }
  }

  if (response.body && typeof response.body.getReader === 'function') {
    const reader = response.body.getReader();
    const chunks: Uint8Array[] = [];
    let totalBytes = 0;
    try {
      while (true) {
        const { done, value } = await reader.read();
        if (done) break;
        totalBytes += value.byteLength;
        if (totalBytes > maxBytes) {
          await reader.cancel().catch(() => {});
          throw new Error('Response exceeds maximum allowed size.');
        }
        chunks.push(value);
      }
      return Buffer.concat(chunks);
    } finally {
      reader.releaseLock();
    }
  }

  const bytes = Buffer.from(await response.text(), 'utf8');
  if (bytes.byteLength > maxBytes) {
    throw new Error('Response exceeds maximum allowed size.');
  }
  return bytes;
}

/**
 * Fetch a public URL with SSRF validation on every redirect hop, timeout
 * control, optional content-type filtering, and a hard response byte cap.
 */
export async function fetchPublicUrl({
  url,
  fetchFn = fetch,
  resolveHost,
  headers,
  timeoutMs = 8_000,
  maxRedirects = DEFAULT_MAX_REDIRECTS,
  maxBytes = DEFAULT_MAX_BYTES,
  allowedContentTypes,
}: FetchPublicUrlOptions): Promise<FetchPublicUrlResult | null> {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    let currentUrl = url;
    for (let hop = 0; hop <= maxRedirects; hop += 1) {
      const safeUrl = await assertPublicHttpUrl(currentUrl, resolveHost);
      const response = await fetchFn(safeUrl.toString(), {
        headers,
        redirect: 'manual',
        signal: controller.signal,
      });

      if (response.status >= 300 && response.status < 400) {
        await response.body?.cancel?.().catch(() => {});
        const location = response.headers?.get('location');
        if (!location) {
          throw new Error('Redirect response missing Location header.');
        }
        if (hop >= maxRedirects) {
          throw new Error('Too many redirects while fetching public URL.');
        }
        currentUrl = new URL(location, safeUrl).toString();
        continue;
      }

      if (!response.ok) {
        await response.body?.cancel?.().catch(() => {});
        return null;
      }

      const contentType = response.headers?.get('content-type')?.toLowerCase() ?? '';
      if (
        allowedContentTypes &&
        allowedContentTypes.length > 0 &&
        contentType &&
        !allowedContentTypes.some((allowed) => contentType.includes(allowed.toLowerCase()))
      ) {
        await response.body?.cancel?.().catch(() => {});
        return null;
      }

      const bytes = await readResponseCapped(response, maxBytes);
      return {
        finalUrl: safeUrl.toString(),
        status: response.status,
        contentType,
        bytes,
        text: bytes.toString('utf8'),
      };
    }

    throw new Error('Too many redirects while fetching public URL.');
  } finally {
    clearTimeout(timeout);
  }
}

async function fetchPageText(
  url: string,
  fetchFn: FetchLike,
  resolveHost: ResolveHost | undefined,
  timeoutMs: number,
): Promise<string | null> {
  const result = await fetchPublicUrl({
    url,
    fetchFn,
    resolveHost,
    headers: {
      Accept: 'text/html,text/plain;q=0.9,*/*;q=0.1',
      'User-Agent': 'ScribeSiteContextBot/0.1',
    },
    timeoutMs,
    maxRedirects: DEFAULT_MAX_REDIRECTS,
    maxBytes: DEFAULT_MAX_BYTES,
    allowedContentTypes: ['text/html', 'text/plain'],
  });
  if (!result) return null;
  return extractReadableTextFromHtml(result.text).slice(0, MAX_PAGE_CHARS);
}

export async function collectPublicSiteContext({
  baseUrl,
  fetchFn = fetch,
  resolveHost,
  timeoutMs = 8_000,
}: {
  baseUrl: string;
  fetchFn?: FetchLike;
  resolveHost?: ResolveHost;
  timeoutMs?: number;
}): Promise<PublicSiteContext> {
  const parsed = await assertPublicHttpUrl(baseUrl, resolveHost);
  const pages: PublicSiteContextPage[] = [];

  for (const url of buildCandidateUrls(parsed)) {
    try {
      const text = await fetchPageText(url, fetchFn, resolveHost, timeoutMs);
      if (text && text.length > 80) {
        pages.push({ url, text });
      }
    } catch {
      // Site context collection is best-effort; one failed public page should
      // not block analysis of the rest of the site.
    }
  }

  const combinedText = pages
    .map((page) => `URL: ${page.url}\n${page.text}`)
    .join('\n\n')
    .slice(0, MAX_COMBINED_CHARS);

  return {
    baseUrl: parsed.toString(),
    pages,
    combinedText,
  };
}
