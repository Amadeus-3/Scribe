import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { buildArticleUrl } from '../domain/internal-links';
import { renderBasicMarkdownToHtml } from '../domain/markdown';
import type { StrapiCredentials } from '../domain/site';
import { StrapiRequestError, requestStrapi, strapiFetch } from './strapi-http';

interface HttpResponseLike {
  ok: boolean;
  status: number;
  statusText: string;
  json(): Promise<unknown>;
  text(): Promise<string>;
}

type FetchLike = (
  url: string,
  init?: {
    method?: string;
    headers?: Record<string, string>;
    body?: string | FormData;
    redirect?: 'follow' | 'manual' | 'error';
    signal?: AbortSignal;
  },
) => Promise<HttpResponseLike>;

/** Strapi resizes pictures before it answers, so an upload may take a while. */
const UPLOAD_TIMEOUT_MS = 60_000;
const SAVE_TIMEOUT_MS = 30_000;
const LOOKUP_TIMEOUT_MS = 10_000;

export interface StrapiInlineImageInput {
  mimeType: string;
  dataBase64: string;
  filename?: string;
  alt?: string | null;
  /** Heading text the image should appear under (matched in the Markdown body). */
  placement?: string | null;
}

export interface StrapiArticleInput {
  title: string;
  slug?: string | null;
  metaDescription?: string | null;
  contentMarkdown?: string | null;
  contentHtml?: string | null;
  image?: {
    mimeType: string;
    dataBase64: string;
    filename?: string;
    alt?: string | null;
  } | null;
  /** In-body images, uploaded to media and embedded into the Markdown content. */
  inlineImages?: StrapiInlineImageInput[];
  /** Resolved Strapi v5 documentId of the chosen category (oneToOne). */
  categoryDocumentId?: string | null;
  /** Resolved Strapi v5 documentIds of the chosen tags (manyToMany). */
  tagDocumentIds?: string[];
  readTime?: string | null;
  author?: string | null;
  date?: string | null;
  featured?: boolean | null;
}

export interface StrapiPublishResult {
  cmsPostId: string;
  documentId: string | null;
  /** The public address, or null when it was sent as a draft nobody can open. */
  url: string | null;
  raw: unknown;
}

export class StrapiPublishError extends Error {
  /** True when trying again cannot help until somebody changes something. */
  readonly permanent: boolean;

  constructor(message: string, options: { permanent?: boolean } = {}) {
    super(message);
    this.name = 'StrapiPublishError';
    this.permanent = options.permanent ?? false;
  }
}

const StrapiCreateResponseSchema = z
  .object({
    data: z
      .object({
        id: z.union([z.string(), z.number()]).optional(),
        documentId: z.string().optional(),
      })
      .passthrough(),
  })
  .passthrough();

const StrapiEntriesSchema = z.object({
  data: z.array(
    z.object({ documentId: z.string(), createdAt: z.string().optional() }).passthrough(),
  ),
});

const StrapiUploadResponseSchema = z
  .array(
    z
      .object({
        id: z.union([z.string(), z.number()]),
        url: z.string().optional(),
      })
      .passthrough(),
  )
  .min(1);

function joinUrl(baseUrl: string, path: string): string {
  return `${baseUrl.replace(/\/+$/, '')}/${path.replace(/^\/+/, '')}`;
}

function contentForFormat(
  article: StrapiArticleInput,
  format: StrapiCredentials['contentFormat'],
): string | Array<{ type: 'paragraph'; children: Array<{ type: 'text'; text: string }> }> {
  if (format === 'MARKDOWN') {
    return article.contentMarkdown ?? article.contentHtml ?? '';
  }

  if (format === 'STRAPI_BLOCKS') {
    const source = article.contentMarkdown ?? article.contentHtml ?? '';
    return source
      .split(/\n{2,}/)
      .map((paragraph) => paragraph.trim())
      .filter((paragraph) => paragraph.length > 0)
      .map((paragraph) => ({
        type: 'paragraph' as const,
        children: [{ type: 'text' as const, text: paragraph }],
      }));
  }

  // The stored HTML can predate the current parser; the Markdown is what the
  // reviewer saw rendered.
  return article.contentMarkdown
    ? renderBasicMarkdownToHtml(article.contentMarkdown)
    : (article.contentHtml ?? '');
}

export function buildStrapiArticlePayload(
  credentials: StrapiCredentials,
  article: StrapiArticleInput,
  uploadedImageId?: string | number | null,
): Record<string, unknown> {
  const data: Record<string, unknown> = {
    [credentials.fieldMap.title]: article.title,
    [credentials.fieldMap.content]: contentForFormat(article, credentials.contentFormat),
  };

  if (article.slug) {
    data[credentials.fieldMap.slug] = article.slug;
  }

  if (credentials.fieldMap.metaDescription && article.metaDescription) {
    data[credentials.fieldMap.metaDescription] = article.metaDescription;
  }

  if (credentials.fieldMap.image && uploadedImageId !== undefined && uploadedImageId !== null) {
    data[credentials.fieldMap.image] = uploadedImageId;
  }

  if (credentials.fieldMap.readTime && article.readTime) {
    data[credentials.fieldMap.readTime] = article.readTime;
  }

  if (credentials.fieldMap.author && article.author) {
    data[credentials.fieldMap.author] = article.author;
  }

  if (credentials.fieldMap.date && article.date) {
    data[credentials.fieldMap.date] = article.date;
  }

  if (credentials.fieldMap.featured && typeof article.featured === 'boolean') {
    data[credentials.fieldMap.featured] = article.featured;
  }

  // Strapi v5 connects relations by documentId. Category is oneToOne (a single
  // entry); tags are manyToMany. Only set when something was resolved.
  if (credentials.fieldMap.category && article.categoryDocumentId) {
    data[credentials.fieldMap.category] = {
      connect: [{ documentId: article.categoryDocumentId }],
    };
  }

  if (credentials.fieldMap.tags && article.tagDocumentIds && article.tagDocumentIds.length > 0) {
    data[credentials.fieldMap.tags] = {
      connect: article.tagDocumentIds.map((documentId) => ({ documentId })),
    };
  }

  return { data };
}

function normalizePlacementText(value: string): string {
  return value
    .replace(/^#+\s*/, '')
    .replace(/\s*#*$/, '')
    .replace(/[*_`]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();
}

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function extractQuotedSnippets(placement: string): string[] {
  const snippets: string[] = [];
  for (const match of placement.matchAll(/['"]([^'"]{8,})['"]/g)) {
    const normalized = normalizePlacementText(match[1] ?? '');
    if (normalized.length >= 8) {
      snippets.push(normalized);
    }
  }
  return snippets;
}

/**
 * Embed uploaded in-body images into Markdown as `![alt](url)`.
 * Matches quoted paragraph snippets first (inserted immediately before the
 * matching paragraph), then heading titles/prefixes (inserted immediately after
 * the heading), and falls back to before a trailing disclaimer or end of doc.
 */
export function embedInlineImagesIntoMarkdown(
  markdown: string,
  images: Array<{ placement?: string | null; alt?: string | null; url: string }>,
): string {
  if (images.length === 0) return markdown;

  // Brackets in a description would end it early, and a line break the paragraph.
  const imageMarkdown = (img: { alt?: string | null; url: string }): string =>
    `![${(img.alt ?? '').replace(/[\\[\]]/g, '\\$&').replace(/\s+/g, ' ')}](${img.url})`;

  let lines = markdown.split(/\r?\n/);
  let remaining = [...images];

  // Pass 1: quoted paragraph-start / snippet match -> insert immediately before paragraph.
  const pass1Out: string[] = [];
  for (const line of lines) {
    const trimmed = line.trim();
    if (trimmed && !trimmed.startsWith('#') && remaining.length > 0) {
      const normalizedLine = normalizePlacementText(trimmed);
      const matched = remaining.filter((img) => {
        if (!img.placement) return false;
        const snippets = extractQuotedSnippets(img.placement);
        return snippets.some((snippet) => normalizedLine.includes(snippet));
      });
      if (matched.length > 0) {
        for (const img of matched) {
          if (pass1Out.length > 0 && pass1Out[pass1Out.length - 1]?.trim() !== '') {
            pass1Out.push('');
          }
          pass1Out.push(imageMarkdown(img), '');
        }
        remaining = remaining.filter((img) => !matched.includes(img));
      }
    }
    pass1Out.push(line);
  }
  lines = pass1Out;

  // Pass 2: heading match -> insert immediately after matching heading.
  const pass2Out: string[] = [];
  for (const line of lines) {
    pass2Out.push(line);
    if (remaining.length === 0) continue;
    const heading = line.match(/^#{1,6}\s+(.+)$/);
    if (!heading) continue;
    const headingText = normalizePlacementText(heading[1] ?? '');
    if (!headingText) continue;

    const colonIdx = headingText.indexOf(':');
    const colonPrefix = colonIdx >= 5 ? headingText.slice(0, colonIdx).trim() : '';
    const colonPrefixPattern =
      colonPrefix.length >= 5
        ? new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(colonPrefix)}(?:$|[^a-z0-9])`)
        : null;

    const matched = remaining.filter((img) => {
      const placement = img.placement ? normalizePlacementText(img.placement) : '';
      if (!placement) return false;
      if (
        headingText === placement ||
        headingText.includes(placement) ||
        placement.includes(headingText)
      ) {
        return true;
      }
      return colonPrefixPattern ? colonPrefixPattern.test(placement) : false;
    });
    for (const img of matched) {
      pass2Out.push('', imageMarkdown(img));
    }
    remaining = remaining.filter((img) => !matched.includes(img));
  }
  lines = pass2Out;

  // Pass 3: unmatched images go immediately before a trailing disclaimer if present, else at end.
  if (remaining.length > 0) {
    let disclaimerIdx = -1;
    for (let i = lines.length - 1; i >= Math.max(0, lines.length - 6); i--) {
      const trimmed = (lines[i] ?? '').trim();
      if (/^(?:\*\*)?disclaimer:/i.test(trimmed)) {
        disclaimerIdx = i;
        break;
      }
    }

    if (disclaimerIdx >= 0) {
      const before = lines.slice(0, disclaimerIdx);
      const after = lines.slice(disclaimerIdx);
      for (const img of remaining) {
        if (before.length > 0 && before[before.length - 1]?.trim() !== '') {
          before.push('');
        }
        before.push(imageMarkdown(img), '');
      }
      lines = [...before, ...after];
    } else {
      for (const img of remaining) {
        lines.push('', imageMarkdown(img));
      }
    }
  }

  return lines.join('\n');
}

/** `status` and `locale` are query parameters in Strapi 5; in the body they are refused or ignored. */
function buildEntryUrl(baseUrl: string, credentials: StrapiCredentials, path: string): string {
  const url = new URL(joinUrl(credentials.apiBaseUrl ?? baseUrl, `/api/${path}`));
  url.searchParams.set(
    'status',
    credentials.publicationStatus === 'PUBLISHED' ? 'published' : 'draft',
  );
  if (credentials.locale) url.searchParams.set('locale', credentials.locale);
  return url.toString();
}

export function buildStrapiCreateUrl(baseUrl: string, credentials: StrapiCredentials): string {
  return buildEntryUrl(baseUrl, credentials, credentials.collectionApiId);
}

export function buildStrapiUpdateUrl(
  baseUrl: string,
  credentials: StrapiCredentials,
  documentId: string,
): string {
  return buildEntryUrl(baseUrl, credentials, `${credentials.collectionApiId}/${documentId}`);
}

export function buildStrapiUploadUrl(baseUrl: string, credentials: StrapiCredentials): string {
  return joinUrl(credentials.apiBaseUrl ?? baseUrl, '/api/upload');
}

/** Media-library display name from a filename: drop the extension, keep the slug. */
export function mediaNameFromFilename(filename: string): string {
  return filename.replace(/\.[^.]+$/, '') || filename;
}

async function uploadImageToStrapi({
  baseUrl,
  credentials,
  image,
  fetchFn,
}: {
  baseUrl: string;
  credentials: StrapiCredentials;
  image: { mimeType: string; dataBase64: string; filename?: string; alt?: string | null };
  fetchFn: FetchLike;
}): Promise<{ id: string | number; url: string | null }> {
  const formData = new FormData();
  const buffer = Buffer.from(image.dataBase64, 'base64');
  const filename = image.filename ?? `article-image.${image.mimeType.split('/')[1] ?? 'png'}`;
  formData.append('files', new Blob([buffer], { type: image.mimeType }), filename);

  // Populate media-library metadata so each asset gets a clean, SEO-friendly name
  // and accessible alt text instead of Strapi's defaults (a hashed filename, empty
  // alt). Many themes read alt from the media entry, not the embedded Markdown.
  const alt = image.alt?.trim();
  const fileInfo: { name: string; alternativeText?: string } = {
    name: mediaNameFromFilename(filename),
  };
  if (alt) {
    fileInfo.alternativeText = alt;
  }
  formData.append('fileInfo', JSON.stringify(fileInfo));

  const raw = await requestStrapi({
    action: 'Strapi image upload',
    apiToken: credentials.apiToken,
    timeoutMs: UPLOAD_TIMEOUT_MS,
    send: (init) =>
      fetchFn(buildStrapiUploadUrl(baseUrl, credentials), {
        method: 'POST',
        ...init,
        body: formData,
      }),
  });
  const uploaded = StrapiUploadResponseSchema.parse(raw)[0];
  if (!uploaded) {
    throw new StrapiPublishError('Strapi upload response did not include a media id.');
  }
  return {
    id: uploaded.id,
    url: uploaded.url ? absoluteMediaUrl(credentials.apiBaseUrl ?? baseUrl, uploaded.url) : null,
  };
}

/**
 * Strapi's own storage answers with `/uploads/...`, which only works on the
 * Strapi address. The site is often on another one.
 */
function absoluteMediaUrl(strapiUrl: string, url: string): string {
  const absolute = /^(?:https?:)?\/\//i.test(url)
    ? new URL(url, strapiUrl)
    : new URL(joinUrl(strapiUrl, url));
  return absolute.toString().replace(/\(/g, '%28').replace(/\)/g, '%29');
}

/** An attempt never lasts longer than this; the recovery job uses the same limit. */
export const PUBLISH_ATTEMPT_LIMIT_MS = 15 * 60_000;
const CLOCK_SKEW_MS = 60_000;

/** Whether a post appeared while one of our attempts to send it was running. */
export function createdDuringAttempt(createdAt: string, attempts: Date[]): boolean {
  const created = Date.parse(createdAt);
  return attempts.some((startedAt) => {
    const elapsed = created - startedAt.getTime();
    return elapsed >= -CLOCK_SKEW_MS && elapsed <= PUBLISH_ATTEMPT_LIMIT_MS;
  });
}

/**
 * The post an earlier attempt of ours created when its answer got lost, or null
 * when the address is free.
 *
 * It counts as ours only if it is the single post at this address, has this
 * title, and appeared while one of our attempts was running. Anything else may
 * be somebody's work, so this refuses rather than guess.
 */
async function findOwnEntry({
  baseUrl,
  credentials,
  article,
  slug,
  earlierAttempts,
  fetchFn,
}: {
  baseUrl: string;
  credentials: StrapiCredentials;
  article: StrapiArticleInput;
  slug: string;
  earlierAttempts: Date[];
  fetchFn: FetchLike;
}): Promise<string | null> {
  const { title: titleField, slug: slugField } = credentials.fieldMap;
  const url = new URL(
    joinUrl(credentials.apiBaseUrl ?? baseUrl, `/api/${credentials.collectionApiId}`),
  );
  url.searchParams.set(`filters[${slugField}][$eq]`, slug);
  // Every post has a draft version, published or not, so this finds them all.
  url.searchParams.set('status', 'draft');
  url.searchParams.set('fields[0]', titleField);
  url.searchParams.set('fields[1]', 'createdAt');
  url.searchParams.set('pagination[pageSize]', '2');
  if (credentials.locale) url.searchParams.set('locale', credentials.locale);

  let entries: z.infer<typeof StrapiEntriesSchema>['data'];
  try {
    const raw = await requestStrapi({
      action: 'Strapi address check',
      apiToken: credentials.apiToken,
      timeoutMs: LOOKUP_TIMEOUT_MS,
      send: (init) => fetchFn(url.toString(), init),
    });
    entries = StrapiEntriesSchema.parse(raw).data;
  } catch (e) {
    if (e instanceof StrapiRequestError && !e.permanent) throw e;
    // The token may not read posts. That only matters when an earlier attempt
    // could have created one; otherwise creating is as safe as it ever was.
    if (earlierAttempts.length === 0) return null;
    throw new StrapiPublishError(
      `An earlier attempt may already have created this post, and Plurafold could not check. ${
        e instanceof StrapiRequestError ? e.message : 'Strapi sent an unexpected answer.'
      } Allow the API token to read (find) posts, then send it again.`,
      { permanent: true },
    );
  }

  const [entry] = entries;
  if (!entry) return null;
  const createdByUs = createdDuringAttempt(entry.createdAt ?? '', earlierAttempts);
  if (entries.length === 1 && entry[titleField] === article.title && createdByUs) {
    return entry.documentId;
  }
  throw new StrapiPublishError(
    `Strapi already has a post with the address "${slug}", and Plurafold will not overwrite it. Give this article another slug, or remove the other post in Strapi.`,
    { permanent: true },
  );
}

interface PublishToStrapiInput {
  baseUrl: string;
  /** Where posts live on the public site, e.g. `/blog`. */
  articlePathPrefix?: string | null;
  credentials: StrapiCredentials;
  article: StrapiArticleInput;
  /** When set, updates that existing Strapi entry in place instead of creating a new one. */
  existingDocumentId?: string | null;
  /** When earlier attempts to send this article started; one may have created the post. */
  earlierAttempts?: Date[];
  fetchFn?: FetchLike;
}

export async function publishToStrapi(input: PublishToStrapiInput): Promise<StrapiPublishResult> {
  try {
    return await sendToStrapi(input);
  } catch (e) {
    if (e instanceof StrapiRequestError) {
      throw new StrapiPublishError(e.message, { permanent: e.permanent });
    }
    if (e instanceof z.ZodError) {
      throw new StrapiPublishError(
        "Strapi sent an answer Plurafold does not understand. Check the Strapi API URL and the collection API ID in the site's setup.",
      );
    }
    throw e;
  }
}

async function sendToStrapi({
  baseUrl,
  articlePathPrefix,
  credentials,
  article,
  existingDocumentId,
  earlierAttempts = [],
  fetchFn = strapiFetch,
}: PublishToStrapiInput): Promise<StrapiPublishResult> {
  // Update the existing entry in place when this article was published before;
  // otherwise create a new one. This keeps the enhance → republish loop clean
  // (no duplicate CMS entries). Settled before any upload, so an address that is
  // taken does not leave pictures behind in the media library.
  const targetDocumentId =
    existingDocumentId ??
    (article.slug
      ? await findOwnEntry({
          baseUrl,
          credentials,
          article,
          slug: article.slug,
          earlierAttempts,
          fetchFn,
        })
      : null);

  const uploadedImageId =
    article.image && credentials.fieldMap.image
      ? (await uploadImageToStrapi({ baseUrl, credentials, image: article.image, fetchFn })).id
      : null;

  // Upload each in-body image to media, then embed it into the Markdown content
  // at its placement so it renders inline in the published article.
  let contentMarkdown = article.contentMarkdown ?? null;
  const inlineImages = article.inlineImages ?? [];
  if (inlineImages.length > 0) {
    const embedded: Array<{ placement?: string | null; alt?: string | null; url: string }> = [];
    for (const image of inlineImages) {
      const uploaded = await uploadImageToStrapi({
        baseUrl,
        credentials,
        image: {
          mimeType: image.mimeType,
          dataBase64: image.dataBase64,
          filename: image.filename,
          alt: image.alt,
        },
        fetchFn,
      });
      if (!uploaded.url) {
        throw new StrapiPublishError('Strapi stored an in-body image without giving its address.');
      }
      embedded.push({ placement: image.placement, alt: image.alt, url: uploaded.url });
    }
    contentMarkdown = embedInlineImagesIntoMarkdown(contentMarkdown ?? '', embedded);
  }

  const raw = await requestStrapi({
    action: targetDocumentId ? 'Strapi update' : 'Strapi publish',
    apiToken: credentials.apiToken,
    timeoutMs: SAVE_TIMEOUT_MS,
    send: ({ headers, ...init }) =>
      fetchFn(
        targetDocumentId
          ? buildStrapiUpdateUrl(baseUrl, credentials, targetDocumentId)
          : buildStrapiCreateUrl(baseUrl, credentials),
        {
          method: targetDocumentId ? 'PUT' : 'POST',
          ...init,
          headers: { ...headers, 'Content-Type': 'application/json' },
          body: JSON.stringify(
            buildStrapiArticlePayload(
              credentials,
              { ...article, contentMarkdown },
              uploadedImageId,
            ),
          ),
        },
      ),
  });
  const { data } = StrapiCreateResponseSchema.parse(raw);
  const id = data.documentId ?? data.id ?? targetDocumentId;
  if (id === undefined || id === null) {
    throw new StrapiPublishError('Strapi response did not include an id or documentId.');
  }

  const savedSlug = data[credentials.fieldMap.slug];
  const slug = typeof savedSlug === 'string' && savedSlug ? savedSlug : article.slug;
  return {
    cmsPostId: String(id),
    documentId: data.documentId ?? targetDocumentId ?? null,
    url:
      slug && credentials.publicationStatus === 'PUBLISHED'
        ? buildArticleUrl(baseUrl, articlePathPrefix, slug)
        : null,
    raw,
  };
}
