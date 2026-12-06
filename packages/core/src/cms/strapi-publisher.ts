import { Buffer } from 'node:buffer';
import { z } from 'zod';
import { renderBasicMarkdownToHtml } from '../domain/markdown';
import type { StrapiCredentials } from '../domain/site';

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
  },
) => Promise<HttpResponseLike>;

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
  url: string | null;
  raw: unknown;
}

export class StrapiPublishError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'StrapiPublishError';
  }
}

const StrapiCreateResponseSchema = z
  .object({
    data: z
      .object({
        id: z.union([z.string(), z.number()]).optional(),
        documentId: z.string().optional(),
        slug: z.string().optional().nullable(),
      })
      .passthrough(),
  })
  .passthrough();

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

  return article.contentHtml ?? article.contentMarkdown ?? '';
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

  if (credentials.locale) {
    data.locale = credentials.locale;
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

  const imageMarkdown = (img: { alt?: string | null; url: string }): string =>
    `![${img.alt ?? ''}](${img.url})`;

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

export function buildStrapiCreateUrl(baseUrl: string, credentials: StrapiCredentials): string {
  const url = new URL(
    joinUrl(credentials.apiBaseUrl ?? baseUrl, `/api/${credentials.collectionApiId}`),
  );
  url.searchParams.set(
    'status',
    credentials.publicationStatus === 'PUBLISHED' ? 'published' : 'draft',
  );
  return url.toString();
}

export function buildStrapiUpdateUrl(
  baseUrl: string,
  credentials: StrapiCredentials,
  documentId: string,
): string {
  const url = new URL(
    joinUrl(credentials.apiBaseUrl ?? baseUrl, `/api/${credentials.collectionApiId}/${documentId}`),
  );
  url.searchParams.set(
    'status',
    credentials.publicationStatus === 'PUBLISHED' ? 'published' : 'draft',
  );
  return url.toString();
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

  const response = await fetchFn(buildStrapiUploadUrl(baseUrl, credentials), {
    method: 'POST',
    headers: {
      Authorization: `bearer ${credentials.apiToken}`,
      Accept: 'application/json',
    },
    body: formData,
  });

  if (!response.ok) {
    const body = await response.text();
    throw new StrapiPublishError(
      `Strapi image upload failed (${response.status} ${response.statusText}): ${body.slice(
        0,
        240,
      )}`,
    );
  }

  const parsed = StrapiUploadResponseSchema.parse(await response.json());
  const uploaded = parsed[0];
  if (!uploaded) {
    throw new StrapiPublishError('Strapi upload response did not include a media id.');
  }
  return { id: uploaded.id, url: uploaded.url ?? null };
}

export async function publishToStrapi({
  baseUrl,
  credentials,
  article,
  existingDocumentId,
  fetchFn = fetch,
}: {
  baseUrl: string;
  credentials: StrapiCredentials;
  article: StrapiArticleInput;
  /** When set, updates that existing Strapi entry in place instead of creating a new one. */
  existingDocumentId?: string | null;
  fetchFn?: FetchLike;
}): Promise<StrapiPublishResult> {
  const uploadedImageId =
    article.image && credentials.fieldMap.image
      ? (await uploadImageToStrapi({ baseUrl, credentials, image: article.image, fetchFn })).id
      : null;

  // Upload each in-body image to media, then embed it into the Markdown content
  // at its placement so it renders inline in the published article.
  let contentMarkdown = article.contentMarkdown ?? null;
  let contentHtml = article.contentHtml ?? null;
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
      if (uploaded.url) {
        embedded.push({ placement: image.placement, alt: image.alt, url: uploaded.url });
      }
    }
    if (embedded.length > 0) {
      contentMarkdown = embedInlineImagesIntoMarkdown(contentMarkdown ?? '', embedded);
      if (credentials.contentFormat === 'HTML') {
        contentHtml = renderBasicMarkdownToHtml(contentMarkdown);
      }
    }
  }

  // Update the existing entry in place when this article was published before;
  // otherwise create a new one. This keeps the enhance → republish loop clean
  // (no duplicate CMS entries).
  const isUpdate = Boolean(existingDocumentId);
  const targetUrl = isUpdate
    ? buildStrapiUpdateUrl(baseUrl, credentials, existingDocumentId as string)
    : buildStrapiCreateUrl(baseUrl, credentials);

  const response = await fetchFn(targetUrl, {
    method: isUpdate ? 'PUT' : 'POST',
    headers: {
      Authorization: `bearer ${credentials.apiToken}`,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(
      buildStrapiArticlePayload(
        credentials,
        { ...article, contentMarkdown, contentHtml },
        uploadedImageId,
      ),
    ),
  });

  if (!response.ok) {
    const body = await response.text();
    throw new StrapiPublishError(
      `Strapi ${isUpdate ? 'update' : 'publish'} failed (${response.status} ${response.statusText}): ${body.slice(0, 240)}`,
    );
  }

  const raw = await response.json();
  const parsed = StrapiCreateResponseSchema.parse(raw);
  const id = parsed.data.documentId ?? parsed.data.id ?? existingDocumentId;
  if (id === undefined || id === null) {
    throw new StrapiPublishError('Strapi response did not include an id or documentId.');
  }

  const slug = parsed.data.slug ?? article.slug;
  return {
    cmsPostId: String(id),
    documentId: parsed.data.documentId ?? existingDocumentId ?? null,
    url: slug ? joinUrl(baseUrl, slug) : null,
    raw,
  };
}
