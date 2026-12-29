import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Actor } from '../auth/authorize';
import { createTestUser, ensureTestOrganization, getTestPrisma, truncateAll } from '../test/db';
import { createSite } from '../services/site-service';
import { upsertStyleGuide } from '../services/style-guide-service';
import { createScribeMcpServer } from './server';

/**
 * Integration coverage for the MCP quality and editing tools: lint_article,
 * preview_article, edit_article_draft, upload_article_image, update_keyword,
 * add_keywords with metadata, and the typo/format gate on submit/update.
 */

const db = getTestPrisma();

let admin: Actor;
let viewer: Actor;

const DISCLAIMER =
  '**Disclaimer:** Solar Blog publishes educational content only. Consult a licensed professional before making decisions.';

// 1x1 transparent PNG.
const TINY_PNG =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==';

// Same keyword density as the main MCP integration test's draft, so the SEO
// gate passes and only the typo/format gate is exercised here.
function buildDraft(extraParagraph = ''): string {
  const filler =
    'Solar batteries store daytime rooftop generation so your home draws clean power during peak utility windows instead of buying expensive grid electricity. Matching inverter capacity to your evening kilowatt-hour load determines real payback speed across seasons and rate plans.';
  const section = Array(4).fill(filler).join('\n\n');
  return [
    'Solar battery storage lets homeowners shift midday solar power into evening peak hours, as of November 2026.',
    '## How solar battery storage works',
    section,
    '| Battery size | Backup hours |\n|---|---|\n| 10 kWh | 12 to 18 |',
    'At 3 percent of daily load, standby losses stay small for most homes.',
    '## Sizing solar battery storage for your home',
    section,
    '## Cost tradeoffs and utility rate plans',
    section,
    '## Conclusion and next steps',
    'Audit 12 months of evening kilowatt-hour usage before choosing solar battery storage capacity.',
    extraParagraph,
    DISCLAIMER,
  ]
    .filter(Boolean)
    .join('\n\n');
}

const DRAFT_FIELDS = {
  keyword: 'solar battery storage',
  title: 'Solar Battery Storage Guide for Homeowners',
  slug: 'solar-battery-storage',
  metaDescription:
    'Learn how solar battery storage works, typical kWh sizing, and real payback tradeoffs for residential solar systems.',
  imagePrompt:
    'Photorealistic modern home exterior at dusk with a wall-mounted home battery beside an electrical panel, 16:9. Avoid logos and text.',
  model: 'claude-opus-5-5',
};

const CHART = {
  placement: "Immediately before the paragraph starting 'At 3 percent of daily load'",
  alt: 'Chart of backup hours by battery size',
  aspectRatio: '16:9',
  prompt: 'Simple flat bar chart of backup hours by battery size.',
};

async function withMcpClient<T>(actor: Actor, fn: (client: Client) => Promise<T>): Promise<T> {
  const server = createScribeMcpServer(db, actor, { appBaseUrl: 'http://localhost:4000' });
  const client = new Client({ name: 'integration-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

function toolText(result: Awaited<ReturnType<Client['callTool']>>): string {
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  return first?.text ?? '';
}

function parseToolJson(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  return JSON.parse(toolText(result) || '{}') as Record<string, unknown>;
}

async function createBlog() {
  const site = await createSite(db, admin, {
    name: 'Solar Blog',
    baseUrl: 'https://solar.example.com',
    articlePathPrefix: '/blog',
    cmsType: 'STRAPI',
  });
  await upsertStyleGuide(db, admin, site.id, {
    systemPrompt: 'Write clear, practical guides for homeowners. Include the disclaimer.',
    requiredDisclaimer: DISCLAIMER,
    bannedPhrases: ['game-changer'],
  });
  return site;
}

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
  await ensureTestOrganization(db);
  const [a, v] = await Promise.all([
    createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' }).then(({ user }) => user),
    createTestUser(db, { email: 'viewer@test.local', role: 'VIEWER' }).then(({ user }) => user),
  ]);
  admin = { id: a.id, role: 'ADMIN', organizationId: a.organizationId };
  viewer = { id: v.id, role: 'VIEWER', organizationId: v.organizationId };
});

describe('Plurafold MCP quality and editing tools (integration)', () => {
  it('queues keywords with metadata, then skips, re-queues and clears fields with update_keyword', async () => {
    const site = await createBlog();

    await withMcpClient(admin, async (client) => {
      const added = parseToolJson(
        await client.callTool({
          name: 'add_keywords',
          arguments: {
            siteId: site.id,
            terms: ['home battery cost'],
            keywords: [
              {
                term: 'solar battery storage',
                intent: 'INFORMATIONAL',
                priority: 7,
                searchVolume: 900,
              },
              { term: 'Solar Battery Storage', priority: 1 },
            ],
          },
        }),
      );
      expect(added.created).toBe(2);

      const keyword = await db.keyword.findFirstOrThrow({
        where: { siteId: site.id, term: 'solar battery storage' },
      });
      expect(keyword).toMatchObject({ intent: 'INFORMATIONAL', priority: 7, searchVolume: 900 });

      const skipped = parseToolJson(
        await client.callTool({
          name: 'update_keyword',
          arguments: { keywordId: keyword.id, status: 'SKIPPED' },
        }),
      );
      expect(skipped.status).toBe('SKIPPED');

      const requeued = parseToolJson(
        await client.callTool({
          name: 'update_keyword',
          arguments: { keywordId: keyword.id, status: 'QUEUED', intent: null, priority: 3 },
        }),
      );
      expect(requeued).toMatchObject({ status: 'QUEUED', intent: null, priority: 3 });

      const audit = await db.auditLog.findFirstOrThrow({
        where: { entityId: keyword.id, action: 'keyword.updated' },
        orderBy: { createdAt: 'desc' },
      });
      expect(audit.actorType).toBe('mcp');

      const empty = await client.callTool({
        name: 'update_keyword',
        arguments: { keywordId: keyword.id },
      });
      expect(empty.isError).toBe(true);
    });

    await withMcpClient(viewer, async (client) => {
      const keyword = await db.keyword.findFirstOrThrow({ where: { siteId: site.id } });
      const denied = await client.callTool({
        name: 'update_keyword',
        arguments: { keywordId: keyword.id, status: 'SKIPPED' },
      });
      expect(denied.isError).toBe(true);
    });
  });

  it('lints drafts, blocks typo/format errors on submit, and previews inline image placement', async () => {
    const site = await createBlog();

    await withMcpClient(admin, async (client) => {
      const broken = buildDraft('Pick teh cheapest **battery option.');

      const lint = parseToolJson(
        await client.callTool({
          name: 'lint_article',
          arguments: { siteId: site.id, contentMarkdown: broken, inlineImages: [CHART] },
        }),
      );
      const lintIds = (lint.issues as Array<{ id: string; severity: string }>)
        .filter((issue) => issue.severity === 'error')
        .map((issue) => issue.id)
        .sort();
      expect(lintIds).toEqual(['misspelling', 'unbalanced-bold']);
      expect((lint.imagePlacements as Array<{ matchedBy: string }>)[0]?.matchedBy).toBe(
        'paragraph',
      );

      const refused = await client.callTool({
        name: 'submit_article_draft',
        arguments: {
          siteId: site.id,
          ...DRAFT_FIELDS,
          contentMarkdown: broken,
          inlineImages: [CHART],
        },
      });
      expect(refused.isError).toBe(true);
      expect(toolText(refused)).toContain('typo/format error');
      expect(await db.article.count()).toBe(0);

      const saved = parseToolJson(
        await client.callTool({
          name: 'submit_article_draft',
          arguments: {
            siteId: site.id,
            ...DRAFT_FIELDS,
            contentMarkdown: buildDraft(),
            inlineImages: [CHART],
          },
        }),
      );
      expect(saved.status).toBe('PENDING_REVIEW');
      expect((saved.lint as { errorCount: number }).errorCount).toBe(0);
      const articleId = saved.articleId as string;

      const preview = parseToolJson(
        await client.callTool({ name: 'preview_article', arguments: { articleId } }),
      );
      const content = preview.content as string;
      const image = `![${CHART.alt}](scribe-preview://inline-image-1)`;
      const imageIdx = content.indexOf(image);
      const paragraphIdx = content.indexOf('At 3 percent of daily load');
      expect(imageIdx).toBeGreaterThan(-1);
      expect(content.slice(imageIdx + image.length, paragraphIdx).trim()).toBe('');

      // The keyword is now DONE, so its status belongs to the pipeline.
      const keyword = await db.keyword.findFirstOrThrow({ where: { siteId: site.id } });
      const requeue = await client.callTool({
        name: 'update_keyword',
        arguments: { keywordId: keyword.id, status: 'QUEUED' },
      });
      expect(requeue.isError).toBe(true);
    });

    await withMcpClient(viewer, async (client) => {
      const article = await db.article.findFirstOrThrow();
      const viewerLint = await client.callTool({
        name: 'lint_article',
        arguments: { articleId: article.id },
      });
      expect(viewerLint.isError).not.toBe(true);
      const viewerPreview = await client.callTool({
        name: 'preview_article',
        arguments: { articleId: article.id },
      });
      expect(viewerPreview.isError).not.toBe(true);
    });
  });

  it('edits drafts with exact find-and-replace and uploads hero and inline images', async () => {
    const site = await createBlog();

    await withMcpClient(admin, async (client) => {
      const saved = parseToolJson(
        await client.callTool({
          name: 'submit_article_draft',
          arguments: {
            siteId: site.id,
            ...DRAFT_FIELDS,
            contentMarkdown: buildDraft(),
            inlineImages: [CHART],
          },
        }),
      );
      const articleId = saved.articleId as string;

      const ambiguous = await client.callTool({
        name: 'edit_article_draft',
        arguments: { articleId, edits: [{ oldText: 'kilowatt-hour', newText: 'kWh' }] },
      });
      expect(ambiguous.isError).toBe(true);
      expect(toolText(ambiguous)).toMatch(/appears \d+ times/);

      const edited = parseToolJson(
        await client.callTool({
          name: 'edit_article_draft',
          arguments: {
            articleId,
            edits: [{ oldText: 'Audit 12 months', newText: 'Review 12 months' }],
            revisionNote: 'Tightened the conclusion',
          },
        }),
      );
      expect(edited.appliedEdits).toBe(1);
      expect(edited.currentVersion).toBe(2);
      const afterEdit = await db.article.findUniqueOrThrow({ where: { id: articleId } });
      expect(afterEdit.contentMarkdown).toContain('Review 12 months of evening');
      expect(afterEdit.contentMarkdown).not.toContain('Audit 12 months');

      const typo = await client.callTool({
        name: 'edit_article_draft',
        arguments: {
          articleId,
          edits: [{ oldText: 'Review 12 months', newText: 'Review teh 12 months' }],
        },
      });
      expect(typo.isError).toBe(true);

      const overridden = parseToolJson(
        await client.callTool({
          name: 'edit_article_draft',
          arguments: {
            articleId,
            edits: [{ oldText: 'Review 12 months', newText: 'Review teh 12 months' }],
            overrideReason: 'Reviewer asked to keep this quoted wording as-is.',
          },
        }),
      );
      expect(overridden.currentVersion).toBe(3);
      const overrideAudit = await db.auditLog.findFirstOrThrow({
        where: { entityId: articleId, action: 'article.updatedViaMcp' },
        orderBy: { createdAt: 'desc' },
      });
      expect((overrideAudit.metadata as Record<string, unknown>).lintErrorIds).toEqual([
        'misspelling',
      ]);

      const hero = parseToolJson(
        await client.callTool({
          name: 'upload_article_image',
          arguments: { articleId, dataBase64: `data:image/png;base64,${TINY_PNG}` },
        }),
      );
      expect(hero).toMatchObject({ target: 'hero', mimeType: 'image/png' });

      const article = parseToolJson(
        await client.callTool({ name: 'get_article', arguments: { articleId } }),
      );
      expect(article.hasHeroImageData).toBe(true);
      const imageId = (article.inlineImages as Array<{ id: string }>)[0]?.id;
      expect(imageId).toBeTruthy();

      const inline = parseToolJson(
        await client.callTool({
          name: 'upload_article_image',
          arguments: { articleId, imageId, mimeType: 'image/png', dataBase64: TINY_PNG },
        }),
      );
      expect(inline).toMatchObject({ target: 'inline', imageId });

      const wrongImage = await client.callTool({
        name: 'upload_article_image',
        arguments: {
          articleId,
          imageId: 'not-this-article',
          mimeType: 'image/png',
          dataBase64: TINY_PNG,
        },
      });
      expect(wrongImage.isError).toBe(true);
    });

    await withMcpClient(viewer, async (client) => {
      const article = await db.article.findFirstOrThrow();
      const denied = await client.callTool({
        name: 'edit_article_draft',
        arguments: { articleId: article.id, title: 'Viewer cannot edit' },
      });
      expect(denied.isError).toBe(true);
    });
  });
});
