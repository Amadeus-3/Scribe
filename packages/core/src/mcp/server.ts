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
import { addKeywords, listKeywords } from '../services/keyword-service';
import { syncSitePosts } from '../services/site-post-service';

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

function formatSafeToolError(err: unknown): string {
  if (err instanceof AuthorizationError) {
    return err.message;
  }
  if (err instanceof ZodError) {
    return err.issues.map((i) => `${i.path.join('.') || 'input'}: ${i.message}`).join('; ');
  }
  if (err instanceof Error) {
    return err.message;
  }
  return 'Unexpected error executing MCP tool.';
}

function safeToolHandler<TArgs>(
  fn: (args: TArgs) => Promise<CallToolResult>,
): (args: TArgs) => Promise<CallToolResult> {
  return async (args: TArgs) => {
    try {
      return await fn(args);
    } catch (err) {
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
 * Construct a per-request Scribe MCP server bound to a narrowed `McpActor`.
 *
 * Security invariant (Spec §10.1.1): This server exposes ONLY reading, live-post
 * syncing, keyword queuing, SEO scoring, and draft creation/revision tools. It
 * NEVER registers approval, publish, rejection, deletion, credential, settings,
 * or user-admin tools — every draft lands in `PENDING_REVIEW` for human approval.
 */
export function createScribeMcpServer(
  db: PrismaClient,
  rawActor: Actor,
  options: { appBaseUrl: string },
): McpServer {
  const actor = asMcpActor(rawActor);
  const server = new McpServer({
    name: 'scribe',
    version: '1.1.0',
  });

  server.registerTool(
    'list_sites',
    {
      title: 'List Scribe sites',
      description:
        'List configured Scribe blogs/sites, whether each has a style guide, and counts of queued keywords, synced live posts, and articles awaiting review.',
      annotations: { readOnlyHint: true },
    },
    safeToolHandler(async () => {
      authorize(actor, 'site.read');
      const sites = await db.site.findMany({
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
        'Fetch the site style guide, SEO rules, target keyword (explicit, by id, or next queued — optionally claiming it IN_PROGRESS), valid internal-link URLs (Scribe published + synced live posts), CMS taxonomy slugs, recent/live articles to avoid cannibalization, and (when articleId is passed) existing draft + SEO issues + review comments.',
      inputSchema: {
        siteId: z.string().min(1).optional().describe('Target site ID (required unless articleId is passed).'),
        keywordId: z.string().min(1).optional().describe('Specific Keyword ID to draft.'),
        keyword: z.string().optional().describe('Free-text target keyword when not using keywordId or pickNextQueued.'),
        pickNextQueued: z
          .boolean()
          .optional()
          .describe('If true and no keyword is given, pick the highest-priority QUEUED keyword for the site.'),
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
      description: 'List keywords for a Scribe site, optionally filtered by status.',
      inputSchema: {
        siteId: z.string().min(1).describe('Site ID.'),
        status: z.enum(KEYWORD_STATUSES).optional().describe('Optional keyword status filter.'),
        limit: z.number().int().min(1).max(200).default(50).describe('Max rows to return (default 50).'),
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
        limit: z.number().int().min(1).max(100).default(30).describe('Max articles to return (default 30).'),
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
        db.review.findMany({
          where: { articleId: args.articleId },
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
        'Run Scribe’s deterministic on-page SEO scorer against a site’s style guide and internal-link allowlist without saving anything. Pass articleId to score an existing saved draft (with optional field overrides), or pass siteId + keyword + draft fields.',
      inputSchema: {
        articleId: z
          .string()
          .min(1)
          .optional()
          .describe('Optional existing article ID (loads stored fields unless overridden below).'),
        siteId: z.string().min(1).optional().describe('Site ID (required when articleId is omitted).'),
        keyword: z.string().min(1).optional().describe('Primary SEO keyword (required when articleId is omitted).'),
        title: z.string().optional().describe('Article title (~50-60 chars).'),
        slug: z.string().optional().describe('Hyphenated URL slug.'),
        metaDescription: z.string().optional().describe('Meta description (140-160 chars).'),
        contentMarkdown: z.string().optional().describe('Full Markdown body.'),
        imagePrompt: z.string().optional().describe('Hero image prompt.'),
        inlineImageCount: z.number().int().min(0).max(20).optional().describe('Planned inline image count.'),
        excludeArticleId: z.string().min(1).optional().describe('Exclude this article ID from internal link candidates.'),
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
        'Sync published posts from the site’s Strapi CMS or public sitemap.xml into Scribe so get_writing_brief and score_article_seo know real internal-link targets and live topics.',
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
      description: 'Add one or more seed keywords to a site’s queue (duplicates are skipped).',
      inputSchema: {
        siteId: z.string().min(1).describe('Site ID.'),
        terms: z.array(z.string().min(1)).min(1).max(100).describe('Keyword strings to queue.'),
      },
    },
    safeToolHandler(async (args) => {
      const created = await addKeywords(db, actor, { siteId: args.siteId, terms: args.terms });
      return jsonToolResult({ siteId: args.siteId, requested: args.terms.length, created });
    }),
  );

  server.registerTool(
    'submit_article_draft',
    {
      title: 'Submit new article draft',
      description:
        'Save a complete SEO article draft to Scribe in PENDING_REVIEW status ($0 OpenRouter cost). Refuses drafts with failing critical SEO checks unless overrideReason is provided. Never auto-publishes.',
      inputSchema: {
        siteId: z.string().min(1).describe('Target site ID.'),
        keywordId: z.string().min(1).optional().describe('Queued/claimed keyword ID from get_writing_brief.'),
        keyword: z.string().optional().describe('Keyword string if not passing keywordId.'),
        title: z.string().min(1).describe('Article title (~50-60 chars).'),
        slug: z.string().min(1).describe('Short lowercase hyphenated URL slug.'),
        metaDescription: z.string().min(1).describe('Meta description (140-160 chars).'),
        contentMarkdown: z.string().min(200).describe('Full Markdown article (do not add another H1).'),
        imagePrompt: z.string().optional().describe('Detailed hero image generation prompt.'),
        inlineImages: z
          .array(DraftInlineImageSchema)
          .max(10)
          .optional()
          .describe('Optional supporting in-body image prompts.'),
        categorySlug: z.string().nullable().optional().describe('Exact category slug from taxonomy if available.'),
        tagSlugs: z.array(z.string()).max(20).optional().describe('Exact tag slugs from taxonomy if available.'),
        model: z
          .string()
          .optional()
          .describe('Label of the external model that wrote the draft (e.g. "claude-sonnet-4-6", "claude-opus-4-6", or "gpt-5").'),
        overrideReason: z
          .string()
          .min(5)
          .max(500)
          .optional()
          .describe('Explicit reason when intentionally saving despite failing critical SEO checks.'),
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
        note: `Saved in PENDING_REVIEW. Open ${reviewUrl} in Scribe to resolve any [VERIFY] markers, generate images, approve, and publish.`,
      });
    }),
  );

  server.registerTool(
    'update_article_draft',
    {
      title: 'Update existing article draft',
      description:
        'Save a revised draft for an existing Scribe article, recording an AI revision and recalculating SEO QA. Returns the article to PENDING_REVIEW for human approval. Cannot revive REJECTED articles; requires allowReopenPublished=true to reopen APPROVED/PUBLISHED articles.',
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
          .describe('External model label (e.g. "claude-sonnet-4-6", "claude-opus-4-6", or "gpt-5").'),
        allowReopenPublished: z
          .boolean()
          .optional()
          .describe('Required (true) when updating an already APPROVED or PUBLISHED article.'),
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
        note: `Updated and placed in PENDING_REVIEW. Open ${reviewUrl} in Scribe to review and approve.`,
      });
    }),
  );

  server.registerResource(
    'article-formulas',
    'scribe://docs/article-formulas',
    {
      title: 'SEO article formulas',
      description: 'Reference article structures matched to search intent (how-to, listicle, comparison, explainer).',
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
      title: 'Write SEO article for Scribe',
      description:
        'Guide Claude/ChatGPT to fetch the brief, research dated primary sources, draft with real internal links, loop SEO QA until green, and submit for human review.',
      argsSchema: {
        siteId: z.string().min(1).describe('Target site ID.'),
        keyword: z.string().optional().describe('Optional target keyword (omit to claim the next queued keyword).'),
        instructions: z.string().optional().describe('Optional extra angle or audience instructions.'),
      },
    },
    async ({ siteId, keyword, instructions }) => ({
      messages: [
        {
          role: 'user',
          content: {
            type: 'text',
            text: [
              `Write a complete, people-first SEO article for Scribe site "${siteId}"${keyword ? ` targeting the keyword "${keyword}"` : ' using the next queued keyword'}.`,
              instructions ? `Extra instructions: ${instructions}` : null,
              '',
              'Follow this workflow using the Scribe MCP tools and resources:',
              keyword
                ? `1. Call get_writing_brief with { siteId: "${siteId}", keyword: ${JSON.stringify(keyword)} }.`
                : `1. Call get_writing_brief with { siteId: "${siteId}", pickNextQueued: true, claim: true }.`,
              '2. Read the MCP resources scribe://docs/article-formulas and scribe://docs/quality-review-checklist if available. Pick the dominant search intent and best-fit article formula, and check liveSitePosts + recentArticles to avoid cannibalizing existing posts.',
              '3. Research primary sources on the web for every statistic, limit, rate, or factual claim, and date every figure ("as of Month Year"). Only insert a [VERIFY: ...] marker where no primary source can be confirmed.',
              '4. Draft following styleGuide, bannedPhrases, seoDraftingRules, and include styleGuide.requiredDisclaimer verbatim if set. Link internally ONLY to exact URLs from internalLinks (never invent same-host URLs).',
              '5. Call score_article_seo repeatedly until zero critical checks fail (and address warnings where possible).',
              '6. Call submit_article_draft (passing your model label in `model`) and share the returned reviewUrl, SEO score, and any remaining [VERIFY] markers for the human reviewer.',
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
      title: 'Revise existing Scribe article',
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
              `Revise Scribe article "${articleId}".`,
              feedback ? `Additional feedback: ${feedback}` : null,
              '',
              'Follow this workflow using the Scribe MCP tools:',
              `1. Call get_writing_brief with { articleId: "${articleId}" } to load the current draft, style guide, SEO issues, and reviewer comments.`,
              '2. Improve the draft to address every SEO issue and review comment while keeping valid internalLinks only and dating all figures.',
              `3. Call score_article_seo (passing excludeArticleId: "${articleId}") to confirm zero critical checks fail.`,
              '4. Call update_article_draft with a concise revisionNote and return the updated SEO score and reviewUrl.',
            ]
              .filter(Boolean)
              .join('\n'),
          },
        },
      ],
    }),
  );

  return server;
}
