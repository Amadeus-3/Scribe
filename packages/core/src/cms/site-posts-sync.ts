import { z } from 'zod';
import { buildArticleUrl, normalizeArticlePathPrefix } from '../domain/internal-links';
import type { StrapiCredentials } from '../domain/site';
import { assertPublicHttpUrl } from '../site-context/public-site-context';

export interface SyncedSitePost {
  url: string;
  slug: string | null;
  title: string;
  source: 'strapi' | 'sitemap';
  externalId: string | null;
}

interface HttpResponseLike {
  ok: boolean;
  status: number;
  statusText: string;
  headers?: {
    get(name: string): string | null;
  };
  json(): Promise<unknown>;
  text(): Promise<string>;
}

export type SyncFetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    redirect?: 'follow' | 'manual' | 'error';
    signal?: AbortSignal;
  },
) => Promise<HttpResponseLike>;

type ResolveHost = (hostname: string) => Promise<Array<{ address: string; family: number }>>;

const MAX_POSTS = 500;
const MAX_STRAPI_PAGES = 5;
const MAX_CHILD_SITEMAPS = 5;
const MAX_SITEMAP_BYTES = 2 * 1024 * 1024;
const SITEMAP_TIMEOUT_MS = 10_000;
const STRAPI_TIMEOUT_MS = 10_000;

const StrapiPostsPageSchema = z
  .object({
    data: z.array(z.record(z.unknown())).default([]),
    meta: z
      .object({
        pagination: z
          .object({
            page: z.number().optional(),
            pageCount: z.number().optional(),
          })
          .optional(),
      })
      .optional(),
  })
  .passthrough();

export class SitePostsSyncError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'SitePostsSyncError';
  }
}

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function decodeXmlEntities(value: string): string {
  return value
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function extractXmlLocs(xml: string): string[] {
  const locs: string[] = [];
  const re = /<loc>\s*(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?\s*<\/loc>/gi;
  let match: RegExpExecArray | null;
  while ((match = re.exec(xml)) !== null) {
    const raw = decodeXmlEntities((match[1] ?? '').trim());
    if (raw) locs.push(raw);
  }
  return locs;
}

function slugToTitle(slug: string): string {
  const words = slug
    .replace(/\.[^.]+$/, '')
    .split(/[-_]+/)
    .map((w) => w.trim())
    .filter(Boolean);
  if (words.length === 0) return slug;
  return words.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join(' ');
}

function isAbortError(err: unknown): boolean {
  return err instanceof Error && err.name === 'AbortError';
}

function readStrapiEntryFields(entry: Record<string, unknown>): Record<string, unknown> {
  const attrs = entry.attributes;
  if (attrs && typeof attrs === 'object' && !Array.isArray(attrs)) {
    return attrs as Record<string, unknown>;
  }
  return entry;
}

export async function fetchStrapiPublishedPosts({
  baseUrl,
  articlePathPrefix,
  credentials,
  fetchFn = fetch as unknown as SyncFetchLike,
  timeoutMs = STRAPI_TIMEOUT_MS,
}: {
  baseUrl: string;
  articlePathPrefix: string | null;
  credentials: StrapiCredentials;
  fetchFn?: SyncFetchLike;
  timeoutMs?: number;
}): Promise<SyncedSitePost[]> {
  const apiRoot = credentials.apiBaseUrl ?? baseUrl;
  const titleField = credentials.fieldMap.title || 'title';
  const slugField = credentials.fieldMap.slug || 'slug';
  const seenUrls = new Set<string>();
  const posts: SyncedSitePost[] = [];
  let strapiVersion: 5 | 4 = 5;

  for (let page = 1; page <= MAX_STRAPI_PAGES && posts.length < MAX_POSTS; page++) {
    const endpoint = new URL(joinUrl(apiRoot, `/api/${credentials.collectionApiId}`));
    endpoint.searchParams.set('fields[0]', titleField);
    endpoint.searchParams.set('fields[1]', slugField);
    if (strapiVersion === 5) {
      endpoint.searchParams.set('status', 'published');
    } else {
      endpoint.searchParams.set('publicationState', 'live');
    }
    endpoint.searchParams.set('pagination[page]', String(page));
    endpoint.searchParams.set('pagination[pageSize]', '100');
    endpoint.searchParams.set('sort', 'publishedAt:desc');
    if (credentials.locale) {
      endpoint.searchParams.set('locale', credentials.locale);
    }

    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), timeoutMs);
    let response: HttpResponseLike;
    try {
      response = await fetchFn(endpoint.toString(), {
        method: 'GET',
        headers: {
          Authorization: `bearer ${credentials.apiToken}`,
          Accept: 'application/json',
        },
        signal: controller.signal,
      });
    } catch (err) {
      if (isAbortError(err)) {
        throw new SitePostsSyncError(`Strapi posts sync timed out after ${timeoutMs}ms.`);
      }
      throw err;
    } finally {
      clearTimeout(timeout);
    }

    // Strapi v4 rejects Strapi v5's `status=published` query parameter with HTTP 400.
    // Fall back to v4's `publicationState=live` and retry page 1 automatically.
    if (!response.ok && response.status === 400 && page === 1 && strapiVersion === 5) {
      strapiVersion = 4;
      page = 0;
      continue;
    }

    if (!response.ok) {
      const body = await response.text();
      throw new SitePostsSyncError(
        `Strapi posts sync failed (${response.status} ${response.statusText}): ${body.slice(0, 240)}`,
      );
    }

    const parsed = StrapiPostsPageSchema.parse(await response.json());
    for (const entry of parsed.data) {
      if (posts.length >= MAX_POSTS) break;
      const fields = readStrapiEntryFields(entry);
      const rawSlug = fields[slugField];
      const rawTitle = fields[titleField];
      const slug = typeof rawSlug === 'string' ? rawSlug.trim() : '';
      if (!slug) continue;

      const url = buildArticleUrl(baseUrl, articlePathPrefix, slug);
      if (!url || seenUrls.has(url)) continue;
      seenUrls.add(url);

      const title =
        typeof rawTitle === 'string' && rawTitle.trim() ? rawTitle.trim() : slugToTitle(slug);
      const docId =
        typeof entry.documentId === 'string'
          ? entry.documentId
          : typeof entry.id === 'number' || typeof entry.id === 'string'
            ? String(entry.id)
            : null;

      posts.push({
        url,
        slug,
        title,
        source: 'strapi',
        externalId: docId,
      });
    }

    const pageCount = parsed.meta?.pagination?.pageCount ?? page;
    if (page >= pageCount || parsed.data.length === 0) {
      break;
    }
  }

  return posts;
}

async function fetchSafeSitemapXml(
  rawUrl: string,
  fetchFn: SyncFetchLike,
  resolveHost?: ResolveHost,
  redirectsLeft = 2,
): Promise<string | null> {
  const safeUrl = await assertPublicHttpUrl(rawUrl, resolveHost);
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), SITEMAP_TIMEOUT_MS);

  try {
    const response = await fetchFn(safeUrl.toString(), {
      method: 'GET',
      headers: {
        Accept: 'application/xml,text/xml,text/plain;q=0.8,*/*;q=0.1',
        'User-Agent': 'ScribeSiteSyncBot/0.1',
      },
      redirect: 'manual',
      signal: controller.signal,
    });

    if (response.status >= 300 && response.status < 400) {
      const location = response.headers?.get('location');
      if (location && redirectsLeft > 0) {
        const nextUrl = new URL(location, safeUrl).toString();
        return fetchSafeSitemapXml(nextUrl, fetchFn, resolveHost, redirectsLeft - 1);
      }
      return null;
    }

    if (!response.ok) {
      return null;
    }

    const contentLength = Number(response.headers?.get('content-length') ?? 0);
    if (Number.isFinite(contentLength) && contentLength > MAX_SITEMAP_BYTES) {
      return null;
    }

    const text = await response.text();
    if (Buffer.byteLength(text, 'utf8') > MAX_SITEMAP_BYTES) {
      return null;
    }
    return text;
  } finally {
    clearTimeout(timeout);
  }
}

function isAssetOrFeedPath(pathname: string): boolean {
  return /\.(xml|jpe?g|png|webp|gif|svg|pdf|css|js|json|ico|txt)$/i.test(pathname);
}

export async function fetchSitemapPosts({
  baseUrl,
  articlePathPrefix,
  fetchFn = fetch as unknown as SyncFetchLike,
  resolveHost,
}: {
  baseUrl: string;
  articlePathPrefix: string | null;
  fetchFn?: SyncFetchLike;
  resolveHost?: ResolveHost;
}): Promise<SyncedSitePost[]> {
  const parsedBase = await assertPublicHttpUrl(baseUrl, resolveHost);
  const siteHost = parsedBase.host.toLowerCase();
  const normalizedPrefix = normalizeArticlePathPrefix(articlePathPrefix);
  const sitemapUrl = new URL('/sitemap.xml', parsedBase.origin).toString();

  const rootXml = await fetchSafeSitemapXml(sitemapUrl, fetchFn, resolveHost);
  if (!rootXml) {
    throw new SitePostsSyncError(`Could not fetch a readable sitemap at ${sitemapUrl}.`);
  }

  const candidatePageUrls: string[] = [];
  if (/<sitemapindex[\s>]/i.test(rootXml)) {
    const childSitemaps = extractXmlLocs(rootXml).slice(0, MAX_CHILD_SITEMAPS);
    for (const childUrl of childSitemaps) {
      try {
        const parsedChild = new URL(childUrl);
        if (parsedChild.host.toLowerCase() !== siteHost) continue;
        const childXml = await fetchSafeSitemapXml(childUrl, fetchFn, resolveHost);
        if (childXml) {
          candidatePageUrls.push(...extractXmlLocs(childXml));
        }
      } catch {
        // Ignore malformed or unreachable child sitemaps; keep what succeeded.
      }
    }
  } else {
    candidatePageUrls.push(...extractXmlLocs(rootXml));
  }

  const seenUrls = new Set<string>();
  const posts: SyncedSitePost[] = [];

  for (const rawLoc of candidatePageUrls) {
    if (posts.length >= MAX_POSTS) break;
    let locUrl: URL;
    try {
      locUrl = new URL(rawLoc);
    } catch {
      continue;
    }
    if (locUrl.protocol !== 'https:' && locUrl.protocol !== 'http:') continue;
    if (locUrl.host.toLowerCase() !== siteHost) continue;

    const cleanPath = locUrl.pathname.replace(/\/+$/, '');
    if (!cleanPath || cleanPath === normalizedPrefix || isAssetOrFeedPath(cleanPath)) continue;

    if (normalizedPrefix && !cleanPath.startsWith(`${normalizedPrefix}/`)) {
      continue;
    }

    const segments = cleanPath.split('/').filter(Boolean);
    const slug = segments[segments.length - 1] ?? '';
    if (!slug) continue;

    locUrl.search = '';
    locUrl.hash = '';
    locUrl.pathname = cleanPath;
    const canonicalUrl = locUrl.toString();
    if (seenUrls.has(canonicalUrl)) continue;
    seenUrls.add(canonicalUrl);

    posts.push({
      url: canonicalUrl,
      slug,
      title: slugToTitle(slug),
      source: 'sitemap',
      externalId: null,
    });
  }

  return posts;
}
