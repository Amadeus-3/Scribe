import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { renderBasicMarkdownToHtml } from '../domain/markdown';
import type { WordPressCredentials } from '../domain/site';
import {
  CmsRequestError,
  createCmsFetch,
  requestCms,
  type CmsResponse,
  type CmsWording,
} from './cms-http';
import {
  createdDuringAttempt,
  embedInlineImagesIntoMarkdown,
  mediaNameFromFilename,
  type StrapiInlineImageInput,
} from './strapi-publisher';

/**
 * WordPress through its built-in REST API, signed in with an Application
 * Password. Existing categories and tags only: this never creates any.
 */

const WORDPRESS: CmsWording = {
  name: 'WordPress',
  addressField: 'WordPress address',
  fixByStatus: {
    401: " Check the username and application password in the site's setup.",
    403: ' Give this WordPress user the Author or Editor role. If it has one, a security plugin may be blocking Plurafold.',
    404: " Check the WordPress address in the site's setup, and that Permalinks in WordPress is not set to Plain.",
  },
};

/** WordPress resizes pictures before it answers, so an upload may take a while. */
const UPLOAD_TIMEOUT_MS = 60_000;
const SAVE_TIMEOUT_MS = 30_000;
const LOOKUP_TIMEOUT_MS = 10_000;

type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | FormData;
    redirect?: 'follow' | 'manual' | 'error';
    signal?: AbortSignal;
  },
) => Promise<CmsResponse>;

const wordPressFetch: FetchLike = createCmsFetch(WORDPRESS);

type ImageInput = Omit<StrapiInlineImageInput, 'placement'>;

export interface WordPressArticleInput {
  title: string;
  slug: string;
  metaDescription?: string | null;
  contentMarkdown?: string | null;
  contentHtml?: string | null;
  image?: ImageInput | null;
  inlineImages?: StrapiInlineImageInput[];
  categorySlug?: string | null;
  tagSlugs?: string[];
}

export interface WordPressPublishResult {
  /**
   * The post's short link, `https://site/?p=42`. A bare number would point at
   * somebody else's post if the site ever moves to another WordPress.
   */
  cmsPostId: string;
  /** The public address, or null when nobody can open it yet. */
  url: string | null;
}

/** These end up in links and pictures, so nothing but a web address may pass. */
const WebAddressSchema = z
  .string()
  .url()
  .refine((value) => /^https?:\/\//i.test(value));

const SavedPostSchema = z.object({
  id: z.number().int().positive(),
  status: z.string(),
  link: WebAddressSchema,
});
const ExistingPostSchema = z.object({
  id: z.number().int().positive(),
  status: z.string(),
  slug: z.string(),
  title: z.object({ raw: z.string() }),
  date_gmt: z.string().nullable(),
});
type ExistingPost = z.infer<typeof ExistingPostSchema>;
const UploadSchema = z.object({
  id: z.number().int().positive(),
  source_url: WebAddressSchema,
});
const TermIdsSchema = z.array(z.object({ id: z.number().int().positive(), slug: z.string() }));
const TermNamesSchema = z.array(z.object({ name: z.string(), slug: z.string() }));

/** WordPress stores names and some titles with `&` written as `&amp;`. */
function decodeEntities(value: string): string {
  return value
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#0?39;/g, "'")
    .replace(/&(?:amp|#0?38);/g, '&');
}

/** WordPress leaves the "Z" off its UTC times. */
const utc = (date: string | null) => `${date}Z`;

const LIVE_STATUSES = ['publish', 'future', 'private'];

/** The install's address, also when its dashboard or API address was pasted. */
function installAddress(baseUrl: string, credentials: WordPressCredentials): string {
  const url = new URL(credentials.apiBaseUrl ?? baseUrl);
  if (url.protocol !== 'https:') {
    throw new CmsRequestError(
      "The WordPress address must start with https://, or the password could be read on the way. Change it in the site's setup.",
      { permanent: true },
    );
  }
  const path = url.pathname.replace(/\/wp-(?:admin|json)(?:\/.*)?$/, '').replace(/\/+$/, '');
  return `${url.origin}${path}`;
}

/** The post's number, if this short link belongs to this very WordPress. */
function postIdOnInstall(shortLink: string | null | undefined, install: string): number | null {
  const match = /^https?:\/\/(.+)\/\?p=(\d+)$/.exec(shortLink ?? '');
  if (!match) return null;
  const withoutWww = (address: string) => address.replace(/^www\./, '');
  return withoutWww(match[1] ?? '') === withoutWww(install.replace(/^https:\/\//, ''))
    ? Number(match[2])
    : null;
}

interface Connection {
  baseUrl: string;
  credentials: WordPressCredentials;
  fetchFn?: FetchLike;
}

function connect({ baseUrl, credentials, fetchFn = wordPressFetch }: Connection) {
  const install = installAddress(baseUrl, credentials);
  const login = Buffer.from(`${credentials.username}:${credentials.applicationPassword}`);

  async function call<T>(
    schema: z.ZodType<T>,
    request: {
      action: string;
      path: string;
      query: Record<string, string>;
      timeoutMs: number;
      /** Present on anything that saves. */
      body?: Record<string, unknown> | FormData;
    },
  ): Promise<{ data: T; /** Of a list: how many there are, seen or not. */ total: number }> {
    const url = new URL(`${install}/wp-json/wp/v2/${request.path}`);
    for (const [name, value] of Object.entries(request.query)) url.searchParams.set(name, value);
    const { body } = request;
    let total = 0;
    const raw = await requestCms({
      cms: WORDPRESS,
      action: request.action,
      authorization: `Basic ${login.toString('base64')}`,
      timeoutMs: request.timeoutMs,
      send: async ({ headers, ...init }) => {
        const response = await fetchFn(url.toString(), {
          ...init,
          method: body ? 'POST' : 'GET',
          headers:
            body && !(body instanceof FormData)
              ? { ...headers, 'Content-Type': 'application/json' }
              : headers,
          ...(body ? { body: body instanceof FormData ? body : JSON.stringify(body) } : {}),
        });
        total = Number(response.headers?.get('X-WP-Total')) || 0;
        return response;
      },
    });
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      throw new CmsRequestError(
        `${request.action} got an answer Plurafold does not understand. Check the WordPress address in the site's setup.`,
      );
    }
    return { data: parsed.data, total };
  }

  return { install, call };
}

type Call = ReturnType<typeof connect>['call'];

const POST_FIELDS = 'id,status,slug,title,date_gmt';

const sameTitle = (a: string, b: string) => decodeEntities(a) === decodeEntities(b);

/** WordPress has one version per post, so saving a "draft" would take it offline. */
function refuseTakingOffline(post: ExistingPost, goesLive: boolean): void {
  if (goesLive || !LIVE_STATUSES.includes(post.status)) return;
  throw new CmsRequestError(
    'This post is already live in WordPress, and saving it as a draft would take it offline. Set "When you approve an article" to publish live in the site\'s setup, then send it again.',
    { permanent: true },
  );
}

/**
 * The post sent before, or null when there is none to update: it was deleted for
 * good, or the website was rebuilt and its number now belongs to another post.
 */
async function findSentPost(
  call: Call,
  id: number,
  versions: Array<{ title: string; slug: string }>,
  attempts: Date[],
): Promise<ExistingPost | null> {
  try {
    const { data: post } = await call(ExistingPostSchema, {
      action: 'WordPress post check',
      path: `posts/${id}`,
      query: { context: 'edit', _fields: POST_FIELDS },
      timeoutMs: LOOKUP_TIMEOUT_MS,
    });
    const isOurs =
      createdDuringAttempt(utc(post.date_gmt), attempts) ||
      versions.some((sent) => sent.slug === post.slug || sameTitle(sent.title, post.title.raw));
    return isOurs ? post : null;
  } catch (e) {
    if (e instanceof CmsRequestError && e.code === 'rest_post_invalid_id') return null;
    throw e;
  }
}

/**
 * The post at the article's address: `own`, or one that an earlier attempt of
 * ours created before its answer got lost, or null when the address is free.
 * Refuses anything else, because WordPress would quietly add "-2" to the address.
 */
async function claimAddress(
  call: Call,
  article: WordPressArticleInput,
  own: ExistingPost | null,
  attempts: Date[],
): Promise<ExistingPost | null> {
  const { data: posts, total } = await call(z.array(ExistingPostSchema), {
    action: 'WordPress post check',
    path: 'posts',
    query: {
      slug: article.slug,
      status: 'any',
      context: 'edit',
      per_page: '2',
      _fields: POST_FIELDS,
    },
    timeoutMs: LOOKUP_TIMEOUT_MS,
  });
  const [post] = posts;
  // An Author does not get to see posts of others here, but they are counted.
  const count = Math.max(posts.length, total);
  if (count === 0) return own;
  if (count === 1 && post) {
    if (post.id === own?.id) return own;
    if (
      !own &&
      sameTitle(post.title.raw, article.title) &&
      createdDuringAttempt(utc(post.date_gmt), attempts)
    ) {
      return post;
    }
  }
  throw new CmsRequestError(
    `WordPress already has a post with the address "${article.slug}", and Plurafold will not overwrite it. Give this article another slug, or remove the other post in WordPress.`,
    { permanent: true },
  );
}

async function uploadImage(call: Call, image: ImageInput): Promise<z.infer<typeof UploadSchema>> {
  const filename = image.filename ?? `article-image.${image.mimeType.split('/')[1] ?? 'png'}`;
  const form = new FormData();
  form.append(
    'file',
    new Blob([Buffer.from(image.dataBase64, 'base64')], { type: image.mimeType }),
    filename,
  );
  form.append('title', mediaNameFromFilename(filename));
  const alt = image.alt?.trim();
  if (alt) form.append('alt_text', alt);
  const { data } = await call(UploadSchema, {
    action: 'WordPress image upload',
    path: 'media',
    query: { _fields: 'id,source_url' },
    timeoutMs: UPLOAD_TIMEOUT_MS,
    body: form,
  });
  return data;
}

/** The numbers WordPress knows these by. Ones it does not have are left out. */
async function termIds(
  call: Call,
  taxonomy: 'categories' | 'tags',
  slugs: string[],
): Promise<number[]> {
  if (slugs.length === 0) return [];
  const { data: terms } = await call(TermIdsSchema, {
    action: `WordPress ${taxonomy} check`,
    path: taxonomy,
    query: { slug: slugs.join(','), per_page: '100', _fields: 'id,slug' },
    timeoutMs: LOOKUP_TIMEOUT_MS,
  });
  return terms.map((term) => term.id);
}

export async function publishToWordPress({
  article,
  existingPostId,
  lastSent,
  earlierAttempts = [],
  ...connection
}: Connection & {
  article: WordPressArticleInput;
  /** The `cmsPostId` of the last time this article was sent. */
  existingPostId?: string | null;
  /** What it was called then, to recognise it by. */
  lastSent?: { title: string; slug: string } | null;
  /** When earlier attempts to send this article started; one may have created the post. */
  earlierAttempts?: Date[];
}): Promise<WordPressPublishResult> {
  const { install, call } = connect(connection);
  const goesLive = connection.credentials.publicationStatus === 'PUBLISHED';

  // Settled before any upload, so a refusal leaves no pictures behind.
  const sentId = postIdOnInstall(existingPostId, install);
  const sent =
    sentId === null
      ? null
      : await findSentPost(
          call,
          sentId,
          [article, ...(lastSent ? [lastSent] : [])],
          earlierAttempts,
        );
  const existing = await claimAddress(call, article, sent, earlierAttempts);
  if (existing) refuseTakingOffline(existing, goesLive);

  const categories = await termIds(
    call,
    'categories',
    article.categorySlug ? [article.categorySlug] : [],
  );
  const tags = await termIds(call, 'tags', article.tagSlugs ?? []);

  const heroId = article.image ? (await uploadImage(call, article.image)).id : null;
  const embedded: Array<{ placement?: string | null; alt?: string | null; url: string }> = [];
  for (const image of article.inlineImages ?? []) {
    const { source_url } = await uploadImage(call, image);
    embedded.push({
      placement: image.placement,
      alt: image.alt,
      // Brackets would end the Markdown link early.
      url: source_url.replace(/\(/g, '%28').replace(/\)/g, '%29'),
    });
  }
  const markdown = embedInlineImagesIntoMarkdown(article.contentMarkdown ?? '', embedded);

  const { data: saved } = await call(SavedPostSchema, {
    action: existing ? 'WordPress update' : 'WordPress publish',
    path: existing ? `posts/${existing.id}` : 'posts',
    query: { _fields: 'id,status,link' },
    timeoutMs: SAVE_TIMEOUT_MS,
    body: {
      title: article.title,
      slug: article.slug,
      content: markdown ? renderBasicMarkdownToHtml(markdown) : (article.contentHtml ?? ''),
      status: goesLive ? 'publish' : 'draft',
      ...(article.metaDescription ? { excerpt: article.metaDescription } : {}),
      ...(heroId ? { featured_media: heroId } : {}),
      ...(categories.length > 0 ? { categories } : {}),
      ...(tags.length > 0 ? { tags } : {}),
    },
  });
  return {
    cmsPostId: `${install}/?p=${saved.id}`,
    url: saved.status === 'publish' ? saved.link : null,
  };
}

/** The site's categories or tags for the pickers: the 100 most used, by name. */
export async function fetchWordPressTaxonomy({
  taxonomy,
  timeoutMs = LOOKUP_TIMEOUT_MS,
  ...connection
}: Omit<Connection, 'fetchFn'> & {
  /** Reading never sends a body, so any fetch will do. */
  fetchFn?: (
    url: string,
    init?: Omit<NonNullable<Parameters<FetchLike>[1]>, 'body'>,
  ) => Promise<CmsResponse>;
  taxonomy: 'categories' | 'tags';
  timeoutMs?: number;
}): Promise<Array<{ name: string; slug: string }>> {
  const { data: terms } = await connect(connection).call(TermNamesSchema, {
    action: `WordPress ${taxonomy} fetch`,
    path: taxonomy,
    query: { per_page: '100', orderby: 'count', order: 'desc', _fields: 'name,slug' },
    timeoutMs,
  });
  return terms
    .map((term) => ({ name: decodeEntities(term.name), slug: term.slug }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
