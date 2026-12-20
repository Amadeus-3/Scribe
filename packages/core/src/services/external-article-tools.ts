import type { PrismaClient } from '@prisma/client';
import { z } from 'zod';
import { authorize, type Actor } from '../auth/authorize';
import { embedInlineImagesIntoMarkdown } from '../cms/strapi-publisher';
import { renderBasicMarkdownToHtml } from '../domain/markdown';
import { applyExactEdits, ExactEditSchema } from '../domain/exact-edits';
import { lintArticle, type ArticleLintReport } from '../seo/article-lint';
import {
  CrossTenantAccessError,
  articleWhere,
  assertSiteInScope,
  scopeFor,
} from '../tenancy/scope';
import {
  updateExternalArticleDraft,
  uploadArticleImage,
  uploadArticleInlineImage,
  type ExternalDraftResult,
} from './article-service';

/**
 * Quality and editing tools for external MCP clients (Claude, ChatGPT).
 *
 * Every write here funnels into an existing, audited service function
 * (`updateExternalArticleDraft`, `uploadArticleImage`, ...), so the SEO and
 * typo/format gates, revision history, audit log and the PENDING_REVIEW human
 * gate all still apply. Nothing in this module can approve or publish.
 *
 * Every read runs in the actor's organisation: an article or site of another
 * organisation gets the same 404 (`CrossTenantAccessError`) as a missing one.
 */

const LintInlineImageSchema = z.object({
  placement: z.string().trim().optional(),
  alt: z.string().trim().optional(),
});

export const LintExternalArticleSchema = z.object({
  articleId: z.string().min(1).optional(),
  siteId: z.string().min(1).optional(),
  contentMarkdown: z.string().optional(),
  title: z.string().optional(),
  metaDescription: z.string().optional(),
  inlineImages: z.array(LintInlineImageSchema).max(10).optional(),
});

/** Lint a saved article (with optional overrides) or an unsaved draft for a site. */
export async function lintExternalArticle(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
): Promise<ArticleLintReport> {
  const scope = scopeFor(actor);
  authorize(actor, 'article.read', scope);
  authorize(actor, 'styleGuide.read', scope);
  const input = LintExternalArticleSchema.parse(rawInput);

  if (input.articleId) {
    const article = await db.article.findFirst({
      where: { id: input.articleId, ...articleWhere(scope) },
      include: {
        images: { orderBy: { position: 'asc' } },
        site: { include: { styleGuide: true } },
      },
    });
    if (!article) throw new CrossTenantAccessError('Article not found.');
    return lintArticle({
      contentMarkdown: input.contentMarkdown ?? article.contentMarkdown ?? '',
      title: input.title ?? article.title,
      metaDescription: input.metaDescription ?? article.metaDescription,
      inlineImages: (input.inlineImages ?? article.images).map((image, position) => ({
        position,
        placement: image.placement ?? null,
        alt: image.alt ?? null,
      })),
      requiredDisclaimer: article.site.styleGuide?.requiredDisclaimer,
    });
  }

  if (!input.siteId || input.contentMarkdown === undefined) {
    throw new Error('Provide articleId, or siteId plus contentMarkdown.');
  }
  await assertSiteInScope(db, input.siteId, scope);
  const styleGuide = await db.styleGuide.findUnique({ where: { siteId: input.siteId } });
  return lintArticle({
    contentMarkdown: input.contentMarkdown,
    title: input.title,
    metaDescription: input.metaDescription,
    inlineImages: input.inlineImages?.map((image, position) => ({
      position,
      placement: image.placement ?? null,
      alt: image.alt ?? null,
    })),
    requiredDisclaimer: styleGuide?.requiredDisclaimer,
  });
}

export const PreviewExternalArticleSchema = z.object({
  articleId: z.string().min(1),
  format: z.enum(['markdown', 'html']).default('markdown'),
});

export interface ArticlePreview {
  articleId: string;
  status: string;
  title: string | null;
  slug: string | null;
  metaDescription: string | null;
  hero: { hasImage: boolean; prompt: string | null };
  inlineImages: Array<{
    position: number;
    alt: string | null;
    placement: string | null;
    uploaded: boolean;
    previewUrl: string;
  }>;
  /** Body exactly as the publisher will build it, with inline images embedded. */
  content: string;
  format: 'markdown' | 'html';
  lintReport: ArticleLintReport;
}

/**
 * Show what the CMS will receive: the body with every inline image embedded
 * where the publisher would put it (placeholder URLs stand in for uploads).
 */
export async function previewExternalArticle(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
): Promise<ArticlePreview> {
  const scope = scopeFor(actor);
  authorize(actor, 'article.read', scope);
  const input = PreviewExternalArticleSchema.parse(rawInput);

  const article = await db.article.findFirst({
    where: { id: input.articleId, ...articleWhere(scope) },
    include: {
      images: { orderBy: { position: 'asc' } },
      site: { include: { styleGuide: true } },
    },
  });
  if (!article) throw new CrossTenantAccessError('Article not found.');

  const markdown = (article.contentMarkdown ?? '').replace(/\r\n?/g, '\n');
  const inlineImages = article.images.map((image, index) => ({
    position: index,
    alt: image.alt,
    placement: image.placement,
    uploaded: image.dataBase64 !== null,
    previewUrl: `scribe-preview://inline-image-${index + 1}`,
  }));
  const embedded = embedInlineImagesIntoMarkdown(
    markdown,
    inlineImages.map((image) => ({
      placement: image.placement,
      alt: image.alt,
      url: image.previewUrl,
    })),
  );

  return {
    articleId: article.id,
    status: article.status,
    title: article.title,
    slug: article.slug,
    metaDescription: article.metaDescription,
    hero: { hasImage: article.imageDataBase64 !== null, prompt: article.imagePrompt },
    inlineImages,
    content: input.format === 'html' ? renderBasicMarkdownToHtml(embedded) : embedded,
    format: input.format,
    lintReport: lintArticle({
      contentMarkdown: markdown,
      title: article.title,
      metaDescription: article.metaDescription,
      inlineImages: inlineImages.map((image) => ({
        position: image.position,
        placement: image.placement,
        alt: image.alt,
      })),
      requiredDisclaimer: article.site.styleGuide?.requiredDisclaimer,
    }),
  };
}

export const EditExternalArticleDraftSchema = z.object({
  edits: z.array(ExactEditSchema).max(50).default([]),
  title: z.string().trim().min(1).max(300).optional(),
  slug: z.string().trim().min(1).max(160).optional(),
  metaDescription: z.string().trim().min(1).max(300).optional(),
  revisionNote: z.string().trim().max(240).optional(),
  model: z.string().trim().min(1).max(120).optional(),
  allowReopenPublished: z.boolean().optional(),
  overrideReason: z.string().trim().min(5).max(500).optional(),
});

export interface ExternalEditResult extends ExternalDraftResult {
  appliedEdits: number;
}

/**
 * Patch a draft with exact find-and-replace edits instead of resending the
 * whole article, then save through `updateExternalArticleDraft` so every gate,
 * revision and audit entry still applies.
 */
export async function editExternalArticleDraft(
  db: PrismaClient,
  actor: Actor,
  id: string,
  rawInput: unknown,
): Promise<ExternalEditResult> {
  const scope = scopeFor(actor);
  authorize(actor, 'article.edit', scope);
  const input = EditExternalArticleDraftSchema.parse(rawInput);
  if (
    input.edits.length === 0 &&
    input.title === undefined &&
    input.slug === undefined &&
    input.metaDescription === undefined
  ) {
    throw new Error('Provide at least one edit, or a new title, slug or metaDescription.');
  }

  const article = await db.article.findFirst({
    where: { id, ...articleWhere(scope) },
    select: { title: true, contentMarkdown: true },
  });
  if (!article) throw new CrossTenantAccessError('Article not found.');

  const original = (article.contentMarkdown ?? '').replace(/\r\n?/g, '\n');
  const contentMarkdown = applyExactEdits(original, input.edits);
  if (input.edits.length > 0 && contentMarkdown === original) {
    throw new Error('The edits made no change to the article.');
  }

  const title = input.title ?? article.title;
  if (!title) throw new Error('This article has no title yet; pass title.');

  const result = await updateExternalArticleDraft(db, actor, id, {
    title,
    slug: input.slug,
    metaDescription: input.metaDescription,
    contentMarkdown,
    revisionNote:
      input.revisionNote ??
      `mcp edit: ${input.edits.length} change${input.edits.length === 1 ? '' : 's'}`,
    model: input.model,
    allowReopenPublished: input.allowReopenPublished,
    overrideReason: input.overrideReason,
  });
  return { ...result, appliedEdits: input.edits.length };
}

export const UploadExternalArticleImageSchema = z.object({
  articleId: z.string().min(1),
  /** Inline image ID from get_article; omit to upload the hero image. */
  imageId: z.string().min(1).optional(),
  mimeType: z.string().trim().min(1).optional(),
  /** Base64 image bytes, or a full data: URL. */
  dataBase64: z.string().min(1),
});

export interface ExternalImageUploadResult {
  articleId: string;
  target: 'hero' | 'inline';
  imageId: string | null;
  mimeType: string;
}

const NOT_UPLOADABLE_STATUSES = new Set(['PUBLISHING', 'ARCHIVED', 'REJECTED']);

/** Attach a hero or inline image (e.g. one made in ChatGPT) to a draft. */
export async function uploadExternalArticleImage(
  db: PrismaClient,
  actor: Actor,
  rawInput: unknown,
): Promise<ExternalImageUploadResult> {
  const scope = scopeFor(actor);
  authorize(actor, 'article.edit', scope);
  const input = UploadExternalArticleImageSchema.parse(rawInput);

  let mimeType = input.mimeType;
  let dataBase64 = input.dataBase64.trim();
  const dataUrl = dataBase64.match(/^data:([^;,]+);base64,(.*)$/s);
  if (dataUrl) {
    mimeType = mimeType ?? dataUrl[1];
    dataBase64 = dataUrl[2] ?? '';
  }
  if (!mimeType) throw new Error('Provide mimeType (e.g. image/png) or a data: URL.');

  const article = await db.article.findFirst({
    where: { id: input.articleId, ...articleWhere(scope) },
    select: { status: true, images: { select: { id: true } } },
  });
  if (!article) throw new CrossTenantAccessError('Article not found.');
  if (NOT_UPLOADABLE_STATUSES.has(article.status)) {
    throw new Error(`Images can't be uploaded while the article is ${article.status}.`);
  }

  if (input.imageId) {
    if (!article.images.some((image) => image.id === input.imageId)) {
      throw new Error('That inline image does not belong to this article.');
    }
    const saved = await uploadArticleInlineImage(db, actor, input.imageId, {
      mimeType,
      dataBase64,
    });
    return {
      articleId: input.articleId,
      target: 'inline',
      imageId: input.imageId,
      mimeType: saved.mimeType ?? mimeType,
    };
  }

  await uploadArticleImage(db, actor, input.articleId, { mimeType, dataBase64 });
  return { articleId: input.articleId, target: 'hero', imageId: null, mimeType };
}
