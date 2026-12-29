import { readFile } from 'node:fs/promises';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { ArticleStatus, KeywordStatus, PrismaClient } from '@prisma/client';
import { z, ZodError } from 'zod';
import { AuthorizationError, authorize, type Actor } from '../auth/authorize';
import { asMcpActor } from '../auth/mcp-actor';
import { DraftInlineImageSchema } from '../ai/article-drafter';
import {
  DraftQualityGateError,
  getArticle,
  getArticleWritingBrief,
  listArticleImages,
  listArticles,
  listSiteArticles,
  scoreSiteDraftSeo,
  submitExternalArticleDraft,
  updateExternalArticleDraft,
} from '../services/article-service';
import {
  addKeywords,
  importKeywords,
  listKeywords,
  updateKeyword,
} from '../services/keyword-service';
import { syncSitePosts } from '../services/site-post-service';
import {
  editExternalArticleDraft,
  lintExternalArticle,
  previewExternalArticle,
  uploadExternalArticleImage,
} from '../services/external-article-tools';
import { ArticleLintGateError, type ArticleLintReport } from '../seo/article-lint';
import { listBrands } from '../services/brand-service';
import { getOrDefaultBrandKitSnapshot } from '../brand/brand-kit-service';
import { createAsset, getAsset, updateAssetSpec } from '../assets/asset-service';
import { PlatformCopySchema } from '../assets/specs';
import { SitePostsSyncError } from '../cms/site-posts-sync';
import { BudgetExceededError } from '../cost/usage';
import { IllegalStateTransitionError } from '../domain/state-machine';
import { UserFacingError } from '../domain/user-facing-error';
import { logger } from '../observability/logger';
import { CrossTenantAccessError, articleWhere, scopeFor, siteWhere } from '../tenancy/scope';

export const MCP_TOOL_NAMES = [
  'list_sites',
  'get_writing_brief',
  'list_keywords',
  'list_articles',
  'get_article',
  'score_article_seo',
  'sync_site_posts',
  'add_keywords',
  'submit_article_draft',
  'update_article_draft',
  'lint_article',
  'preview_article',
  'edit_article_draft',
  'upload_article_image',
  'update_keyword',
  'list_brands',
  'get_brand_kit',
  'create_asset',
  'update_asset_spec',
  'preview_asset',
] as const;

export type McpToolName = (typeof MCP_TOOL_NAMES)[number];

export const MCP_RESOURCE_URIS = [
  'scribe://docs/article-formulas',
  'scribe://docs/quality-review-checklist',
] as const;

const KEYWORD_STATUSES = [
  'QUEUED',
  'IN_PROGRESS',
  'DONE',
  'SKIPPED',
] as const satisfies readonly KeywordStatus[];

const SEARCH_INTENTS = ['INFORMATIONAL', 'COMMERCIAL', 'TRANSACTIONAL', 'NAVIGATIONAL'] as const;

const ARTICLE_STATUSES = [
  'QUEUED',
  'BRIEFED',
  'BRIEF_APPROVED',
  'DRAFTING',
  'DRAFTED',
  'QA_PASSED',
  'QA_FAILED',
  'PENDING_REVIEW',
  'CHANGES_REQUESTED',
  'APPROVED',
  'PUBLISHING',
  'PUBLISHED',
  'PUBLISH_FAILED',
  'REJECTED',
  'ARCHIVED',
] as const satisfies readonly ArticleStatus[];

const DOCS_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../../../docs/ai-project');

async function readGuideDoc(filename: string): Promise<string> {
  return readFile(resolve(DOCS_DIR, filename), 'utf8');
}

function buildReviewUrl(appBaseUrl: string, articleId: string): string {
  return new URL(`/articles/${articleId}`, appBaseUrl).toString();
}

function jsonToolResult(payload: unknown): CallToolResult {
  return {
    content: [{ type: 'text', text: JSON.stringify(payload, null, 2) }],
  };
}

/** Compact lint output for tool results: counts plus every issue. */
function lintSummary(report: ArticleLintReport) {
  return {
    errorCount: report.errorCount,
    warningCount: report.warningCount,
    issues: report.issues,
    imagePlacements: report.imagePlacements,
  };
}

/** Errors whose message is written for the person, or the app acting for them. */
const READABLE_ERRORS = [
  AuthorizationError,
  BudgetExceededError,
  CrossTenantAccessError,
  IllegalStateTransitionError,
  SitePostsSyncError,
  UserFacingError,
] as const;

/**
 * True for a bare `new Error('…')`. The article and keyword services refuse this
 * way ("Archived articles cannot be edited."), and the app needs those words to
 * correct itself. Prisma, fetch and runtime errors all have a class of their
 * own, and system errors carry a `code`, so none of them match.
 */
function isPlainRefusal(err: unknown): err is Error {
  return err instanceof Error && Object.getPrototypeOf(err) === Error.prototype && !('code' in err);
}

function formatSafeToolError(err: unknown): string {
  if (err instanceof ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
  }
  if (READABLE_ERRORS.some((type) => err instanceof type) || isPlainRefusal(err)) {
    return (err as Error).message;
  }
  // The rest can name tables, hosts or values: that belongs in our log only.
  logger.error(
    {
      errorType: err instanceof Error ? err.name : typeof err,
      errorMessage: err instanceof Error ? err.message : 'Unknown MCP tool failure',
    },
    'MCP tool failed',
  );
  return 'Something went wrong in Plurafold. Please try again.';
}

function safeToolHandler<TArgs>(
  fn: (args: TArgs) => Promise<CallToolResult>,
): (args: TArgs) => Promise<CallToolResult> {
  return async (args: TArgs) => {
    try {
      return await fn(args);
    } catch (err) {
      if (err instanceof ArticleLintGateError) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  error: err.message,
                  lintErrors: err.lintReport.issues.filter((issue) => issue.severity === 'error'),
                  lintWarningCount: err.lintReport.warningCount,
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      if (err instanceof DraftQualityGateError) {
        return {
          isError: true,
          content: [
            {
              type: 'text',
              text: JSON.stringify(
                {
                  error: err.message,
                  criticalFailures: err.criticalFailures,
                  seoReport: err.seoReport,
                },
                null,
                2,
              ),
            },
          ],
        };
      }
      return {
        isError: true,
        content: [{ type: 'text', text: formatSafeToolError(err) }],
      };
    }
  };
}

/**
 * Construct a per-request Plurafold MCP server bound to a narrowed `McpActor`.
 *
 * Security invariant (Spec §10.1.1): This server exposes ONLY reading, live-post
 * syncing, keyword queuing and editing, SEO scoring, typo/format linting,
 * publish previews (read-only), draft creation/revision, and draft image upload
 * tools. It NEVER registers approval, publish, rejection, deletion, credential,
 * settings, style-guide, or user-admin tools — every draft lands in
 * `PENDING_REVIEW` for human approval.
 *
 * Tenancy invariant: the actor carries the token owner's organisation, and
 * every tool reads and writes through the scoped services (or, for the two
 * direct queries here, through `scopeFor(actor)`), so a client only ever sees
 * its own organisation's sites, articles and brands.
 */
export function createScribeMcpServer(
  db: PrismaClient,
  rawActor: Actor,
  options: {
    appBaseUrl: string;
    /** Ask the worker to write or draw an asset. The server itself sends no events. */
    requestAsset?: (request: {
      assetId: string;
      brandId: string;
      mode: 'generate' | 'render';
    }) => Promise<void>;
  },
): McpServer {
  const actor = asMcpActor(rawActor);
  const server = new McpServer({
    name: 'scribe',
    version: '1.2.0',
  });

  server.registerTool(
    'list_sites',
    {
      title: 'List Plurafold sites',
      description:
        'List configured Plurafold blogs/sites, whether each has a style guide, and counts of queued keywords, synced live posts, and articles awaiting review.',
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async () => {
      const scope = scopeFor(actor);
      authorize(actor, 'site.read', scope);
      const sites = await db.site.findMany({
        where: siteWhere(scope),
        orderBy: { createdAt: 'desc' },
        select: {
          id: true,
          name: true,
          baseUrl: true,
          articlePathPrefix: true,
          cmsType: true,
          status: true,
          styleGuide: { select: { id: true } },
          _count: {
            select: {
              keywords: { where: { status: 'QUEUED' } },
              articles: { where: { status: 'PENDING_REVIEW' } },
              sitePosts: true,
            },
          },
        },
      });

      return jsonToolResult({
        sites: sites.map((site) => ({
          id: site.id,
          name: site.name,
          baseUrl: site.baseUrl,
          articlePathPrefix: site.articlePathPrefix,
          cmsType: site.cmsType,
          status: site.status,
          hasStyleGuide: Boolean(site.styleGuide),
          queuedKeywords: site._count.keywords,
          pendingReviewArticles: site._count.articles,
          syncedLivePosts: site._count.sitePosts,
        })),
      });
    }),
  );

  server.registerTool(
    'get_writing_brief',
    {
      title: 'Get article writing brief',
      description:
        'Fetch the site style guide, SEO rules, target keyword (explicit, by id, or next queued — optionally claiming it IN_PROGRESS), valid internal-link URLs (Plurafold published + synced live posts), CMS taxonomy slugs, recent/live articles to avoid cannibalization, and (when articleId is passed) existing draft + SEO issues + review comments.',
      inputSchema: {
        siteId: z
          .string()
          .min(1)
          .optional()
          .describe('Target site ID (required unless articleId is passed).'),
        keywordId: z.string().min(1).optional().describe('Specific Keyword ID to draft.'),
        keyword: z
          .string()
          .optional()
          .describe('Free-text target keyword when not using keywordId or pickNextQueued.'),
        pickNextQueued: z
          .boolean()
          .optional()
          .describe(
            'If true and no keyword is given, pick the highest-priority QUEUED keyword for the site.',
          ),
        claim: z
          .boolean()
          .optional()
          .describe(
            'If true, atomically claim the selected QUEUED keyword as IN_PROGRESS so concurrent sessions do not pick it (auto-reclaimed after 2h if abandoned).',
          ),
        articleId: z
          .string()
          .min(1)
          .optional()
          .describe('Existing article ID when revising/improving an article.'),
      },
      annotations: { readOnlyHint: false },
    },
    safeToolHandler(async (args) => {
      const brief = await getArticleWritingBrief(db, actor, args);
      return jsonToolResult({
        ...brief,
        reviewUrl: brief.existingArticle
          ? buildReviewUrl(options.appBaseUrl, brief.existingArticle.id)
          : null,
      });
    }),
  );

  server.registerTool(
    'list_keywords',
    {
      title: 'List site keywords',
      description: 'List keywords for a Plurafold site, optionally filtered by status.',
      inputSchema: {
        siteId: z.string().min(1).describe('Site ID.'),
        status: z.enum(KEYWORD_STATUSES).optional().describe('Optional keyword status filter.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(200)
          .default(50)
          .describe('Max rows to return (default 50).'),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async (args) => {
      const all = await listKeywords(db, actor, args.siteId);
      const filtered = args.status ? all.filter((k) => k.status === args.status) : all;
      const sliced = filtered.slice(0, args.limit);
      return jsonToolResult({
        totalMatching: filtered.length,
        keywords: sliced.map((k) => ({
          id: k.id,
          term: k.term,
          status: k.status,
          intent: k.intent,
          priority: k.priority,
          searchVolume: k.searchVolume,
          difficulty: k.difficulty,
          source: k.source,
          sourcedAt: k.sourcedAt,
        })),
      });
    }),
  );

  server.registerTool(
    'list_articles',
    {
      title: 'List articles',
      description: 'List compact article summaries (without full Markdown bodies or image blobs).',
      inputSchema: {
        siteId: z.string().min(1).optional().describe('Optional site ID filter.'),
        status: z.enum(ARTICLE_STATUSES).optional().describe('Optional article status filter.'),
        limit: z
          .number()
          .int()
          .min(1)
          .max(100)
          .default(30)
          .describe('Max articles to return (default 30).'),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async (args) => {
      const all = args.siteId
        ? await listSiteArticles(db, actor, args.siteId)
        : await listArticles(db, actor);
      const filtered = args.status ? all.filter((a) => a.status === args.status) : all;
      const sliced = filtered.slice(0, args.limit);
      return jsonToolResult({
        totalMatching: filtered.length,
        articles: sliced.map((a) => ({
          id: a.id,
          siteId: a.siteId,
          keyword: a.keyword,
          title: a.title,
          slug: a.slug,
          status: a.status,
          wordCount: a.wordCount,
          seoScore: a.seoReport?.score ?? null,
          seoVerdict: a.seoReport?.verdict ?? null,
          llmModel: a.llmModel,
          currentVersion: a.currentVersion,
          updatedAt: a.updatedAt,
          reviewUrl: buildReviewUrl(options.appBaseUrl, a.id),
        })),
      });
    }),
  );

  server.registerTool(
    'get_article',
    {
      title: 'Get article details',
      description:
        'Fetch an article’s Markdown, metadata, SEO report, in-body image prompts (without binary blobs), and recent review feedback.',
      inputSchema: {
        articleId: z.string().min(1).describe('Article ID.'),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async (args) => {
      const article = await getArticle(db, actor, args.articleId);
      if (!article) {
        return {
          isError: true,
          content: [{ type: 'text', text: 'Article not found.' }],
        };
      }
      const [images, reviews] = await Promise.all([
        listArticleImages(db, actor, args.articleId),
        // getArticle already proved the article is ours; the scoped where keeps
        // this read safe on its own.
        db.review.findMany({
          where: { articleId: args.articleId, article: articleWhere(scopeFor(actor)) },
          orderBy: { createdAt: 'desc' },
          take: 5,
          select: { decision: true, reason: true, createdAt: true },
        }),
      ]);

      return jsonToolResult({
        id: article.id,
        siteId: article.siteId,
        keywordId: article.keywordId,
        keyword: article.keyword,
        title: article.title,
        slug: article.slug,
        metaDescription: article.metaDescription,
        imagePrompt: article.imagePrompt,
        hasHeroImageData: Boolean(article.imageDataBase64),
        contentMarkdown: article.contentMarkdown,
        status: article.status,
        wordCount: article.wordCount,
        seoReport: article.seoReport,
        categorySlug: article.categorySlug,
        tagSlugs: article.tagSlugs,
        llmModel: article.llmModel,
        currentVersion: article.currentVersion,
        createdAt: article.createdAt,
        updatedAt: article.updatedAt,
        inlineImages: images.map((img) => ({
          id: img.id,
          position: img.position,
          placement: img.placement,
          alt: img.alt,
          aspectRatio: img.aspectRatio,
          prompt: img.prompt,
          hasImageData: Boolean(img.dataBase64),
        })),
        recentReviews: reviews,
        reviewUrl: buildReviewUrl(options.appBaseUrl, article.id),
      });
    }),
  );

  server.registerTool(
    'score_article_seo',
    {
      title: 'Score article SEO (dry run)',
      description:
        'Run Plurafold’s deterministic on-page SEO scorer against a site’s style guide and internal-link allowlist without saving anything. Pass articleId to score an existing saved draft (with optional field overrides), or pass siteId + keyword + draft fields.',
      inputSchema: {
        articleId: z
          .string()
          .min(1)
          .optional()
          .describe('Optional existing article ID (loads stored fields unless overridden below).'),
        siteId: z
          .string()
          .min(1)
          .optional()
          .describe('Site ID (required when articleId is omitted).'),
        keyword: z
          .string()
          .min(1)
          .optional()
          .describe('Primary SEO keyword (required when articleId is omitted).'),
        title: z.string().optional().describe('Article title (~50-60 chars).'),
        slug: z.string().optional().describe('Hyphenated URL slug.'),
        metaDescription: z.string().optional().describe('Meta description (140-160 chars).'),
        contentMarkdown: z.string().optional().describe('Full Markdown body.'),
        imagePrompt: z.string().optional().describe('Hero image prompt.'),
        inlineImageCount: z
          .number()
          .int()
          .min(0)
          .max(20)
          .optional()
          .describe('Planned inline image count.'),
        excludeArticleId: z
          .string()
          .min(1)
          .optional()
          .describe('Exclude this article ID from internal link candidates.'),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async (args) => {
      const result = await scoreSiteDraftSeo(db, actor, args);
      return jsonToolResult(result);
    }),
  );

  server.registerTool(
    'sync_site_posts',
    {
      title: 'Sync existing live site posts',
      description:
        'Sync published posts from the site’s Strapi CMS or public sitemap.xml into Plurafold so get_writing_brief and score_article_seo know real internal-link targets and live topics.',
      inputSchema: {
        siteId: z.string().min(1).describe('Site ID.'),
        source: z
          .enum(['auto', 'strapi', 'sitemap'])
          .default('auto')
          .describe('Sync source: auto (Strapi if configured, else sitemap), strapi, or sitemap.'),
      },
    },
    safeToolHandler(async (args) => {
      const result = await syncSitePosts(db, actor, args.siteId, { source: args.source });
      return jsonToolResult({
        siteId: args.siteId,
        source: result.source,
        syncedCount: result.syncedCount,
        posts: result.posts.slice(0, 50).map((p) => ({
          title: p.title,
          slug: p.slug,
          url: p.url,
          source: p.source,
        })),
      });
    }),
  );

  server.registerTool(
    'add_keywords',
    {
      title: 'Queue keywords',
      description:
        'Add keywords to a site’s queue (duplicates are skipped). Pass plain `terms`, or `keywords` with research metadata (intent, priority, searchVolume, difficulty). Higher priority is drafted first.',
      inputSchema: {
        siteId: z.string().min(1).describe('Site ID.'),
        terms: z
          .array(z.string().min(1))
          .min(1)
          .max(100)
          .optional()
          .describe('Keyword strings to queue.'),
        keywords: z
          .array(
            z.object({
              term: z.string().min(1).describe('Keyword phrase.'),
              intent: z.enum(SEARCH_INTENTS).optional().describe('Search intent.'),
              priority: z
                .number()
                .int()
                .min(-1000)
                .max(1000)
                .optional()
                .describe('Higher is drafted first (default 0).'),
              searchVolume: z
                .number()
                .int()
                .min(0)
                .optional()
                .describe('Monthly search volume, if known.'),
              difficulty: z
                .number()
                .int()
                .min(0)
                .max(100)
                .optional()
                .describe('Keyword difficulty 0-100, if known.'),
            }),
          )
          .min(1)
          .max(100)
          .optional()
          .describe('Keywords with metadata to queue.'),
      },
    },
    safeToolHandler(async (args) => {
      if (!args.terms?.length && !args.keywords?.length) {
        throw new Error('Provide terms or keywords.');
      }
      let created = 0;
      if (args.terms?.length) {
        created += await addKeywords(db, actor, { siteId: args.siteId, terms: args.terms });
      }
      if (args.keywords?.length) {
        created += await importKeywords(db, actor, {
          siteId: args.siteId,
          keywords: args.keywords,
        });
      }
      const requested = (args.terms?.length ?? 0) + (args.keywords?.length ?? 0);
      return jsonToolResult({ siteId: args.siteId, requested, created });
    }),
  );

  server.registerTool(
    'submit_article_draft',
    {
      title: 'Submit new article draft',
      description:
        'Save a complete SEO article draft to Plurafold in PENDING_REVIEW status ($0 OpenRouter cost). Refuses drafts with failing critical SEO checks or typo/format errors (run lint_article first) unless overrideReason is provided. Never auto-publishes.',
      inputSchema: {
        siteId: z.string().min(1).describe('Target site ID.'),
        keywordId: z
          .string()
          .min(1)
          .optional()
          .describe('Queued/claimed keyword ID from get_writing_brief.'),
        keyword: z.string().optional().describe('Keyword string if not passing keywordId.'),
        title: z.string().min(1).describe('Article title (~50-60 chars).'),
        slug: z.string().min(1).describe('Short lowercase hyphenated URL slug.'),
        metaDescription: z.string().min(1).describe('Meta description (140-160 chars).'),
        contentMarkdown: z
          .string()
          .min(200)
          .describe('Full Markdown article (do not add another H1).'),
        imagePrompt: z.string().optional().describe('Detailed hero image generation prompt.'),
        inlineImages: z
          .array(DraftInlineImageSchema)
          .max(10)
          .optional()
          .describe('Optional supporting in-body image prompts.'),
        categorySlug: z
          .string()
          .nullable()
          .optional()
          .describe('Exact category slug from taxonomy if available.'),
        tagSlugs: z
          .array(z.string())
          .max(20)
          .optional()
          .describe('Exact tag slugs from taxonomy if available.'),
        model: z
          .string()
          .optional()
          .describe(
            'Label of the external model that wrote the draft (e.g. "claude-sonnet-4-6", "claude-opus-4-6", or "gpt-5").',
          ),
        overrideReason: z
          .string()
          .min(5)
          .max(500)
          .optional()
          .describe(
            'Explicit reason when intentionally saving despite failing critical SEO checks or lint errors.',
          ),
      },
    },
    safeToolHandler(async (args) => {
      const result = await submitExternalArticleDraft(db, actor, args);
      const reviewUrl = buildReviewUrl(options.appBaseUrl, result.article.id);
      return jsonToolResult({
        articleId: result.article.id,
        status: result.article.status,
        reviewUrl,
        wordCount: result.article.wordCount,
        currentVersion: result.article.currentVersion,
        linksStripped: result.linksStripped,
        seoReport: result.seoReport,
        lint: lintSummary(result.lintReport),
        note: `Saved in PENDING_REVIEW. Open ${reviewUrl} in Plurafold to resolve any [VERIFY] markers, generate images, approve, and publish.`,
      });
    }),
  );

  server.registerTool(
    'update_article_draft',
    {
      title: 'Update existing article draft',
      description:
        'Save a revised draft for an existing Plurafold article, recording an AI revision and recalculating SEO QA. Refuses typo/format errors unless overrideReason is provided. For small fixes prefer edit_article_draft. Returns the article to PENDING_REVIEW for human approval. Cannot revive REJECTED articles; requires allowReopenPublished=true to reopen APPROVED/PUBLISHED articles.',
      inputSchema: {
        articleId: z.string().min(1).describe('Existing article ID.'),
        title: z.string().min(1).describe('Updated article title.'),
        slug: z.string().min(1).optional().describe('Updated URL slug.'),
        metaDescription: z.string().min(1).optional().describe('Updated meta description.'),
        imagePrompt: z.string().optional().describe('Updated hero image prompt.'),
        contentMarkdown: z.string().min(200).describe('Updated Markdown body.'),
        categorySlug: z.string().nullable().optional().describe('Updated category slug.'),
        tagSlugs: z.array(z.string()).max(20).optional().describe('Updated tag slugs.'),
        inlineImages: z
          .array(DraftInlineImageSchema)
          .max(10)
          .optional()
          .describe('Updated in-body image prompts (already-uploaded images are preserved).'),
        revisionNote: z.string().optional().describe('Short note explaining what changed.'),
        model: z
          .string()
          .optional()
          .describe(
            'External model label (e.g. "claude-sonnet-4-6", "claude-opus-4-6", or "gpt-5").',
          ),
        allowReopenPublished: z
          .boolean()
          .optional()
          .describe('Required (true) when updating an already APPROVED or PUBLISHED article.'),
        overrideReason: z
          .string()
          .min(5)
          .max(500)
          .optional()
          .describe('Explicit reason when intentionally saving despite lint errors.'),
      },
    },
    safeToolHandler(async (args) => {
      const { articleId, ...rest } = args;
      const result = await updateExternalArticleDraft(db, actor, articleId, rest);
      const reviewUrl = buildReviewUrl(options.appBaseUrl, result.article.id);
      return jsonToolResult({
        articleId: result.article.id,
        status: result.article.status,
        reviewUrl,
        wordCount: result.article.wordCount,
        currentVersion: result.article.currentVersion,
        linksStripped: result.linksStripped,
        seoReport: result.seoReport,
        lint: lintSummary(result.lintReport),
        note: `Updated and placed in PENDING_REVIEW. Open ${reviewUrl} in Plurafold to review and approve.`,
      });
    }),
  );

  server.registerTool(
    'lint_article',
    {
      title: 'Lint article for typos and Markdown format (dry run)',
      description:
        'Check a draft for near-certain misspellings, repeated words, unclosed bold, broken links, tables whose rows don’t match the header, "---" that turns text into a heading, leftover placeholders, and inline image placements that match nothing. Errors block submit/update; warnings are advisory. Pass articleId to lint a saved draft (with optional overrides), or siteId + contentMarkdown for an unsaved draft. Saves nothing.',
      inputSchema: {
        articleId: z.string().min(1).optional().describe('Saved article to lint.'),
        siteId: z.string().min(1).optional().describe('Site ID, when linting an unsaved draft.'),
        contentMarkdown: z.string().optional().describe('Markdown body (required with siteId).'),
        title: z.string().optional().describe('Title to check for typos.'),
        metaDescription: z.string().optional().describe('Meta description to check for typos.'),
        inlineImages: z
          .array(
            z.object({
              placement: z.string().optional().describe('Placement text as you will submit it.'),
              alt: z.string().optional().describe('Alt text.'),
            }),
          )
          .max(10)
          .optional()
          .describe('Inline image placements to check against the body.'),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async (args) => {
      const report = await lintExternalArticle(db, actor, args);
      return jsonToolResult(lintSummary(report));
    }),
  );

  server.registerTool(
    'preview_article',
    {
      title: 'Preview article as the CMS will receive it',
      description:
        'Return a saved article’s body exactly as the publisher will build it, with every inline image embedded where it will land (placeholder URLs stand in for uploads), plus a lint report. Use it to confirm chart placement before a human approves. Read-only.',
      inputSchema: {
        articleId: z.string().min(1).describe('Article ID.'),
        format: z
          .enum(['markdown', 'html'])
          .default('markdown')
          .describe('markdown (default) or html as rendered for HTML-mode CMS sites.'),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async (args) => {
      const preview = await previewExternalArticle(db, actor, args);
      return jsonToolResult({
        ...preview,
        lintReport: lintSummary(preview.lintReport),
        reviewUrl: buildReviewUrl(options.appBaseUrl, preview.articleId),
      });
    }),
  );

  server.registerTool(
    'edit_article_draft',
    {
      title: 'Edit article draft with exact find-and-replace',
      description:
        'Apply exact find-and-replace edits to a saved draft instead of resending the whole article. Each oldText must appear exactly once (copy it from get_article) unless replaceAll is true. Optionally replace title, slug or metaDescription. Saves through the same SEO and typo/format gates as update_article_draft and returns the article to PENDING_REVIEW.',
      inputSchema: {
        articleId: z.string().min(1).describe('Article ID.'),
        edits: z
          .array(
            z.object({
              oldText: z
                .string()
                .min(1)
                .describe('Exact text to replace, copied from the current draft.'),
              newText: z.string().describe('Replacement text (empty string deletes oldText).'),
              replaceAll: z
                .boolean()
                .default(false)
                .describe('Replace every occurrence instead of exactly one.'),
            }),
          )
          .max(50)
          .default([])
          .describe('Edits applied in order.'),
        title: z.string().min(1).optional().describe('New title.'),
        slug: z.string().min(1).optional().describe('New slug.'),
        metaDescription: z.string().min(1).optional().describe('New meta description.'),
        revisionNote: z
          .string()
          .max(240)
          .optional()
          .describe('Short note explaining what changed.'),
        model: z.string().optional().describe('External model label.'),
        allowReopenPublished: z
          .boolean()
          .optional()
          .describe('Required (true) when editing an already APPROVED or PUBLISHED article.'),
        overrideReason: z
          .string()
          .min(5)
          .max(500)
          .optional()
          .describe('Explicit reason when intentionally saving despite lint errors.'),
      },
    },
    safeToolHandler(async (args) => {
      const { articleId, ...rest } = args;
      const result = await editExternalArticleDraft(db, actor, articleId, rest);
      const reviewUrl = buildReviewUrl(options.appBaseUrl, result.article.id);
      return jsonToolResult({
        articleId: result.article.id,
        status: result.article.status,
        appliedEdits: result.appliedEdits,
        reviewUrl,
        wordCount: result.article.wordCount,
        currentVersion: result.article.currentVersion,
        linksStripped: result.linksStripped,
        seoScore: result.seoReport.score,
        seoVerdict: result.seoReport.verdict,
        seoReport: result.seoReport,
        lint: lintSummary(result.lintReport),
      });
    }),
  );

  server.registerTool(
    'upload_article_image',
    {
      title: 'Upload hero or inline image',
      description:
        'Attach an image file (e.g. one made in ChatGPT) to a draft: the hero image, or an inline image by its imageId from get_article. Accepts base64 bytes or a data: URL; JPEG, PNG, WebP, AVIF or GIF up to 5 MB. Never publishes.',
      inputSchema: {
        articleId: z.string().min(1).describe('Article ID.'),
        imageId: z
          .string()
          .min(1)
          .optional()
          .describe('Inline image ID from get_article. Omit to upload the hero image.'),
        mimeType: z.string().optional().describe('e.g. image/png (optional with a data: URL).'),
        dataBase64: z.string().min(1).describe('Base64 image bytes or a data: URL.'),
      },
    },
    safeToolHandler(async (args) => {
      const result = await uploadExternalArticleImage(db, actor, args);
      return jsonToolResult({
        ...result,
        reviewUrl: buildReviewUrl(options.appBaseUrl, result.articleId),
      });
    }),
  );

  server.registerTool(
    'update_keyword',
    {
      title: 'Update keyword',
      description:
        'Change a keyword’s intent, priority, search volume or difficulty; skip it (status SKIPPED); re-queue it or release a stale claim (status QUEUED). Keywords that already have an article, or are DONE, keep their pipeline status. Use null to clear a metadata field.',
      inputSchema: {
        keywordId: z.string().min(1).describe('Keyword ID from list_keywords.'),
        status: z
          .enum(['QUEUED', 'SKIPPED'])
          .optional()
          .describe('QUEUED re-queues or releases a claim; SKIPPED parks it.'),
        intent: z
          .enum(SEARCH_INTENTS)
          .nullable()
          .optional()
          .describe('Search intent, or null to clear.'),
        priority: z
          .number()
          .int()
          .min(-1000)
          .max(1000)
          .optional()
          .describe('Higher is drafted first.'),
        searchVolume: z
          .number()
          .int()
          .min(0)
          .nullable()
          .optional()
          .describe('Monthly search volume, or null.'),
        difficulty: z
          .number()
          .int()
          .min(0)
          .max(100)
          .nullable()
          .optional()
          .describe('Difficulty 0-100, or null.'),
      },
    },
    safeToolHandler(async (args) => {
      const { keywordId, ...changes } = args;
      const keyword = await updateKeyword(db, actor, keywordId, changes);
      return jsonToolResult({
        id: keyword.id,
        siteId: keyword.siteId,
        term: keyword.term,
        status: keyword.status,
        intent: keyword.intent,
        priority: keyword.priority,
        searchVolume: keyword.searchVolume,
        difficulty: keyword.difficulty,
      });
    }),
  );

  server.registerResource(
    'article-formulas',
    'scribe://docs/article-formulas',
    {
      title: 'SEO article formulas',
      description:
        'Reference article structures matched to search intent (how-to, listicle, comparison, explainer).',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.toString(),
          mimeType: 'text/markdown',
          text: await readGuideDoc('article-formulas.md'),
        },
      ],
    }),
  );

  server.registerResource(
    'quality-review-checklist',
    'scribe://docs/quality-review-checklist',
    {
      title: 'SEO quality review checklist',
      description: 'Pre-submission editorial, E-E-A-T, and on-page SEO quality checklist.',
      mimeType: 'text/markdown',
    },
    async (uri) => ({
      contents: [
        {
          uri: uri.toString(),
          mimeType: 'text/markdown',
          text: await readGuideDoc('quality-review-checklist.md'),
        },
      ],
    }),
  );

  server.registerPrompt(
    'write_seo_article',
    {
      title: 'Write SEO article for Plurafold',
      description:
        'Guide Claude/ChatGPT to fetch the brief, research dated primary sources, draft with real internal links, loop SEO QA until green, and submit for human review.',
      argsSchema: {
        siteId: z.string().min(1).describe('Target site ID.'),
        keyword: z
          .string()
          .optional()
          .describe('Optional target keyword (omit to claim the next queued keyword).'),
        instructions: z
          .string()
          .optional()
          .describe('Optional extra angle or audience instructions.'),
      },
    },
    async ({ siteId, keyword, instructions }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Write a complete, people-first SEO article for Plurafold site "${siteId}"${keyword ? ` targeting the keyword "${keyword}"` : ' using the next queued keyword'}.`,
              instructions ? `Extra instructions: ${instructions}` : null,
              '',
              'Follow this workflow using the Plurafold MCP tools and resources:',
              keyword
                ? `1. Call get_writing_brief with { siteId: "${siteId}", keyword: ${JSON.stringify(keyword)} }.`
                : `1. Call get_writing_brief with { siteId: "${siteId}", pickNextQueued: true, claim: true }.`,
              '2. Read the MCP resources scribe://docs/article-formulas and scribe://docs/quality-review-checklist if available. Pick the dominant search intent and best-fit article formula, and check liveSitePosts + recentArticles to avoid cannibalizing existing posts.',
              '3. Research primary sources on the web for every statistic, limit, rate, or factual claim, and date every figure ("as of Month Year"). Only insert a [VERIFY: ...] marker where no primary source can be confirmed.',
              '4. Draft following styleGuide, bannedPhrases, seoDraftingRules, and include styleGuide.requiredDisclaimer verbatim if set. Link internally ONLY to exact URLs from internalLinks (never invent same-host URLs).',
              '5. Call score_article_seo repeatedly until zero critical checks fail (and address warnings where possible).',
              '6. Call lint_article with the draft body, title, meta description and inline image placements. Fix every error and every unmatched image placement (quote the start of the target paragraph, with no apostrophe inside the quotes).',
              '7. Call submit_article_draft (passing your model label in `model`), then preview_article to confirm where each inline image lands. Share the returned reviewUrl, SEO score, lint warnings, and any remaining [VERIFY] markers for the human reviewer.',
            ]
              .filter(Boolean)
              .join('\n'),
          },
        },
      ],
    }),
  );

  server.registerPrompt(
    'revise_seo_article',
    {
      title: 'Revise existing Plurafold article',
      description:
        'Guide Claude/ChatGPT to fetch an existing article’s brief, fix SEO issues and reviewer feedback, and submit the revision.',
      argsSchema: {
        articleId: z.string().min(1).describe('Article ID to revise.'),
        feedback: z.string().optional().describe('Optional additional user feedback.'),
      },
    },
    async ({ articleId, feedback }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Revise Plurafold article "${articleId}".`,
              feedback ? `Additional feedback: ${feedback}` : null,
              '',
              'Follow this workflow using the Plurafold MCP tools:',
              `1. Call get_writing_brief with { articleId: "${articleId}" } to load the current draft, style guide, SEO issues, and reviewer comments.`,
              '2. Improve the draft to address every SEO issue and review comment while keeping valid internalLinks only and dating all figures.',
              `3. Call score_article_seo (passing excludeArticleId: "${articleId}") and lint_article (passing articleId plus your new content) to confirm zero critical checks fail and zero lint errors.`,
              '4. For targeted fixes call edit_article_draft with exact find-and-replace edits; use update_article_draft only for a full rewrite. Include a concise revisionNote and return the updated SEO score, lint summary and reviewUrl.',
            ]
              .filter(Boolean)
              .join('\n'),
          },
        },
      ],
    }),
  );

  server.registerTool(
    'list_brands',
    {
      title: 'List Plurafold brands',
      description:
        'List configured brands in the active workspace with their primary URL, languages, and status.',
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async () => {
      const brands = await listBrands(db, actor);
      return jsonToolResult({ brands });
    }),
  );

  server.registerTool(
    'get_brand_kit',
    {
      title: 'Get Brand Kit snapshot',
      description:
        'Fetch a brand’s current palette roles/schemes, typography, voice, context pack, and handles.',
      inputSchema: {
        brandId: z.string().min(1).describe('Brand ID.'),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async ({ brandId }) => {
      const snapshot = await getOrDefaultBrandKitSnapshot(db, actor, brandId);
      return jsonToolResult({ brandId, snapshot });
    }),
  );

  server.registerTool(
    'create_asset',
    {
      title: 'Create media asset draft',
      description:
        'Create a new POST, CAROUSEL, STORY, SLIDES, or REEL. Pass a spec to use your own content, or leave it out and Plurafold writes it. The asset is rendered and then waits for human review (never approved automatically).',
      inputSchema: {
        brandId: z.string().min(1),
        kind: z.enum(['POST', 'CAROUSEL', 'STORY', 'SLIDES', 'REEL']),
        title: z.string().min(1).max(200),
        templateId: z.string().min(1),
        aspectRatio: z
          .enum(['4:5', '1:1', '9:16', '16:9'])
          .optional()
          .describe('Leave out to use the usual shape for the kind (a REEL or STORY is 9:16).'),
        language: z.string().min(2).max(16).default('en'),
        formatProfiles: z.array(z.string().min(1)).default([]),
        spec: z.unknown().optional(),
        copy: PlatformCopySchema.optional(),
      },
    },
    safeToolHandler(async (input) => {
      const asset = await createAsset(db, actor, { ...input, autoGenerated: true });
      await options.requestAsset?.({
        assetId: asset.id,
        brandId: asset.brandId,
        mode: input.spec === undefined ? 'generate' : 'render',
      });
      return jsonToolResult({
        asset,
        reviewUrl: new URL(`/assets/${asset.id}`, options.appBaseUrl).toString(),
      });
    }),
  );

  server.registerTool(
    'update_asset_spec',
    {
      title: 'Update media asset spec',
      description: 'Update the structured spec and platform captions of a media asset draft.',
      inputSchema: {
        assetId: z.string().min(1),
        title: z.string().min(1).max(200).optional(),
        templateId: z.string().min(1).optional(),
        aspectRatio: z.enum(['4:5', '1:1', '9:16', '16:9']).optional(),
        formatProfiles: z.array(z.string().min(1)).optional(),
        spec: z.unknown(),
        copy: PlatformCopySchema.optional(),
        note: z.string().max(400).optional(),
      },
    },
    safeToolHandler(async ({ assetId, ...rest }) => {
      const asset = await updateAssetSpec(db, actor, assetId, rest);
      await options.requestAsset?.({ assetId: asset.id, brandId: asset.brandId, mode: 'render' });
      return jsonToolResult({
        asset,
        reviewUrl: new URL(`/assets/${asset.id}`, options.appBaseUrl).toString(),
      });
    }),
  );

  server.registerTool(
    'preview_asset',
    {
      title: 'Preview media asset state & QA report',
      description:
        'Read-only preview of an asset’s current spec, captions, QA report, and output counts.',
      inputSchema: {
        assetId: z.string().min(1),
      },
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async ({ assetId }) => {
      const asset = await getAsset(db, actor, assetId);
      if (!asset) {
        return { isError: true, content: [{ type: 'text', text: 'Asset not found.' }] };
      }
      return jsonToolResult({
        assetId: asset.id,
        status: asset.status,
        currentVersion: asset.currentVersion,
        cleanExportReady: asset.status === 'APPROVED',
        spec: asset.spec,
        copy: asset.copy,
        qaReport: asset.qaReport,
        outputs: asset.outputs.filter((o) => o.version === asset.currentVersion),
        reviewUrl: new URL(`/assets/${asset.id}`, options.appBaseUrl).toString(),
      });
    }),
  );

  return server;
}
