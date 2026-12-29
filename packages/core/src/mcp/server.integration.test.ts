import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Actor } from '../auth/authorize';
import { asMcpActor } from '../auth/mcp-actor';
import { createTestUser, ensureTestOrganization, getTestPrisma, truncateAll } from '../test/db';
import { createSite } from '../services/site-service';
import { upsertStyleGuide } from '../services/style-guide-service';
import {
  ArticleApprovalBlockedError,
  approveArticle,
  rejectArticle,
} from '../services/article-service';
import { createScribeMcpServer } from './server';

const db = getTestPrisma();

let admin: Actor;
let editor: Actor;
let viewer: Actor;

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

function parseToolJson(result: Awaited<ReturnType<Client['callTool']>>): Record<string, unknown> {
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  return JSON.parse(first?.text ?? '{}') as Record<string, unknown>;
}

function buildGoodMarkdown(extraParagraph = ''): string {
  const filler =
    'Solar batteries store daytime rooftop generation so your home draws clean power during peak utility windows instead of buying expensive grid electricity. Matching inverter capacity to your evening kilowatt-hour load determines real payback speed across seasons and rate plans.';
  const section = Array(4).fill(filler).join('\n\n');
  return [
    'Solar battery storage lets homeowners shift midday solar power into evening peak hours, cutting utility bills by 35% to 60% as of November 2026.',
    '## How solar battery storage works',
    'A hybrid inverter routes rooftop solar to household loads first, charges the lithium iron phosphate battery second, and exports surplus energy last. Compare that with our [synced live post](https://solar.example.com/blog/live-synced-guide) and [published Plurafold guide](https://solar.example.com/blog/existing-solar-guide) alongside [NREL solar storage data](https://www.nrel.gov/research).',
    section,
    '## Sizing solar battery storage for your home',
    '- Lithium iron phosphate (LFP) cells typically last 4,000 to 6,000 cycles as of November 2026.',
    '- A 10 kWh battery covers essential circuits for 12 to 18 hours during outages.',
    section,
    '## Cost tradeoffs and utility rate plans',
    section,
    '## Conclusion and next steps',
    'Audit 12 months of evening kilowatt-hour usage before choosing solar battery storage capacity, and compare itemized quotes from licensed installers.',
    extraParagraph,
  ]
    .filter(Boolean)
    .join('\n\n');
}

const GOOD_IMAGE_PROMPT =
  'Photorealistic modern home exterior at dusk with a sleek wall-mounted home battery unit beside an electrical panel, warm evening lighting, 16:9 aspect ratio. Avoid brand logos, text, and watermarks.';

beforeAll(async () => {
  await db.$connect();
});

afterAll(async () => {
  await db.$disconnect();
});

beforeEach(async () => {
  await truncateAll(db);
  await ensureTestOrganization(db);
  const [a, e, v] = await Promise.all([
    createTestUser(db, { email: 'admin@test.local', role: 'ADMIN' }).then(({ user }) => user),
    createTestUser(db, { email: 'editor@test.local', role: 'EDITOR' }).then(({ user }) => user),
    createTestUser(db, { email: 'viewer@test.local', role: 'VIEWER' }).then(({ user }) => user),
  ]);
  admin = { id: a.id, role: 'ADMIN', organizationId: a.organizationId };
  editor = { id: e.id, role: 'EDITOR', organizationId: e.organizationId };
  viewer = { id: v.id, role: 'VIEWER', organizationId: v.organizationId };
});

describe('Plurafold MCP server (integration)', () => {
  it('merges SitePost targets, blocks fake links & critical fails unless overridden, enforces VERIFY approval gate, and narrows MCP reopen powers', async () => {
    const site = await createSite(db, admin, {
      name: 'Solar Blog',
      baseUrl: 'https://solar.example.com',
      articlePathPrefix: '/blog',
      cmsType: 'STRAPI',
    });
    await upsertStyleGuide(db, admin, site.id, {
      systemPrompt: 'Write clear, practical guides for homeowners. Include a clear disclaimer.',
      bannedPhrases: ['game-changer'],
      topicPillars: ['Solar storage'],
    });

    // Seed one Plurafold PUBLISHED article and one synced SitePost from live site.
    const existingKw = await db.keyword.create({
      data: { siteId: site.id, term: 'existing solar guide', status: 'DONE' },
    });
    await db.article.create({
      data: {
        siteId: site.id,
        keywordId: existingKw.id,
        title: 'Existing Solar Guide',
        slug: 'existing-solar-guide',
        status: 'PUBLISHED',
        contentMarkdown: 'Published content.',
        currentVersion: 1,
      },
    });
    await db.sitePost.create({
      data: {
        siteId: site.id,
        url: 'https://solar.example.com/blog/live-synced-guide',
        slug: 'live-synced-guide',
        title: 'Live Synced Guide',
        source: 'sitemap',
      },
    });

    await withMcpClient(admin, async (client) => {
      const sitesRes = parseToolJson(await client.callTool({ name: 'list_sites', arguments: {} }));
      expect((sitesRes.sites as Array<{ syncedLivePosts: number }>)[0]?.syncedLivePosts).toBe(1);

      await client.callTool({
        name: 'add_keywords',
        arguments: { siteId: site.id, terms: ['solar battery storage'] },
      });

      // Claim keyword when fetching brief.
      const brief = parseToolJson(
        await client.callTool({
          name: 'get_writing_brief',
          arguments: { siteId: site.id, pickNextQueued: true, claim: true },
        }),
      );
      const kw = brief.keyword as { id: string; term: string; claimed: boolean };
      expect(kw.term).toBe('solar battery storage');
      expect(kw.claimed).toBe(true);
      expect(brief.internalLinks).toEqual([
        {
          title: 'Existing Solar Guide',
          url: 'https://solar.example.com/blog/existing-solar-guide',
        },
        { title: 'Live Synced Guide', url: 'https://solar.example.com/blog/live-synced-guide' },
      ]);
      expect((brief.liveSitePosts as Array<{ slug: string }>).map((p) => p.slug)).toEqual([
        'live-synced-guide',
      ]);

      const claimedRow = await db.keyword.findUniqueOrThrow({ where: { id: kw.id } });
      expect(claimedRow.status).toBe('IN_PROGRESS');
      expect(claimedRow.claimedAt).toBeInstanceOf(Date);

      // Dry-run score catches invented internal link and missing disclaimer as critical fails.
      const withFakeLink = buildGoodMarkdown(
        'Also read [fake post](https://solar.example.com/blog/made-up-post).',
      );
      const badScore = parseToolJson(
        await client.callTool({
          name: 'score_article_seo',
          arguments: {
            siteId: site.id,
            keyword: 'solar battery storage',
            title: 'Solar Battery Storage Guide for Homeowners',
            slug: 'solar-battery-storage',
            metaDescription:
              'Learn how solar battery storage works, typical kWh sizing, and real payback tradeoffs for residential solar systems.',
            contentMarkdown: withFakeLink,
            imagePrompt: GOOD_IMAGE_PROMPT,
          },
        }),
      );
      expect(badScore.disallowedInternalLinks).toEqual([
        'https://solar.example.com/blog/made-up-post',
      ]);
      expect((badScore.seoReport as { verdict: string }).verdict).toBe('fail');

      // Submitting while critical checks fail is refused unless overrideReason is supplied.
      const refusedSubmit = await client.callTool({
        name: 'submit_article_draft',
        arguments: {
          siteId: site.id,
          keywordId: kw.id,
          title: 'Solar Battery Storage Guide for Homeowners',
          slug: 'solar-battery-storage',
          metaDescription:
            'Learn how solar battery storage works, typical kWh sizing, and real payback tradeoffs for residential solar systems.',
          contentMarkdown: withFakeLink,
          imagePrompt: GOOD_IMAGE_PROMPT,
          model: 'claude-sonnet-4-6',
        },
      });
      expect(refusedSubmit.isError).toBe(true);

      // Clean draft WITH disclaimer and [VERIFY] marker passes soft gate and saves.
      const cleanWithVerify = buildGoodMarkdown(
        '*Disclaimer: This guide is for informational purposes only.*\n\nFederal credit details: [VERIFY: current credit rate].',
      );
      const submitRes = parseToolJson(
        await client.callTool({
          name: 'submit_article_draft',
          arguments: {
            siteId: site.id,
            keywordId: kw.id,
            title: 'Solar Battery Storage Guide for Homeowners',
            slug: 'solar-battery-storage',
            metaDescription:
              'Learn how solar battery storage works, typical kWh sizing, and real payback tradeoffs for residential solar systems.',
            contentMarkdown: cleanWithVerify,
            imagePrompt: GOOD_IMAGE_PROMPT,
            inlineImages: [
              {
                placement: 'How solar battery storage works',
                alt: 'Diagram showing solar panels feeding inverter and home battery',
                aspectRatio: '16:9',
                prompt:
                  'Clean flat vector diagram of solar array, hybrid inverter, LFP battery, and grid meter.',
              },
            ],
            model: 'claude-sonnet-4-6',
          },
        }),
      );

      const articleId = submitRes.articleId as string;
      expect(submitRes.status).toBe('PENDING_REVIEW');

      // Dry-run score by articleId works without re-sending body.
      const scoreById = parseToolJson(
        await client.callTool({ name: 'score_article_seo', arguments: { articleId } }),
      );
      expect(scoreById.unresolvedVerifyMarkers).toEqual(['[VERIFY: current credit rate]']);

      // Human approval is blocked while [VERIFY] markers remain.
      await expect(approveArticle(db, admin, articleId)).rejects.toThrow(
        ArticleApprovalBlockedError,
      );

      // MCP actor cannot call approveArticle either.
      await expect(approveArticle(db, asMcpActor(admin, 'tok'), articleId)).rejects.toThrow(
        /human reviewer/i,
      );

      // Simulate uploaded binary on the inline image, remove [VERIFY], and approve as human.
      const dbArticle = await db.article.findUniqueOrThrow({
        where: { id: articleId },
        include: { images: true },
      });
      expect(Number(dbArticle.costUsd)).toBe(0);
      await db.articleImage.update({
        where: { id: dbArticle.images[0]!.id },
        data: { mimeType: 'image/png', dataBase64: Buffer.from('fake-png').toString('base64') },
      });

      const resolvedMarkdown = buildGoodMarkdown(
        '*Disclaimer: This guide is for informational purposes only.*',
      );
      await client.callTool({
        name: 'update_article_draft',
        arguments: {
          articleId,
          title: 'Solar Battery Storage Guide for Homeowners',
          contentMarkdown: resolvedMarkdown,
          revisionNote: 'Resolved VERIFY marker',
        },
      });
      await approveArticle(db, admin, articleId);

      // Reopening an APPROVED article via MCP without allowReopenPublished is refused.
      const blockedReopen = await client.callTool({
        name: 'update_article_draft',
        arguments: {
          articleId,
          title: 'Solar Battery Storage: Sizing and Payback Guide',
          contentMarkdown: resolvedMarkdown,
        },
      });
      expect(blockedReopen.isError).toBe(true);

      // Reopening WITH allowReopenPublished: true succeeds, preserves uploaded image, and moves to PENDING_REVIEW.
      const reopened = parseToolJson(
        await client.callTool({
          name: 'update_article_draft',
          arguments: {
            articleId,
            title: 'Solar Battery Storage: Sizing and Payback Guide',
            contentMarkdown: resolvedMarkdown,
            inlineImages: [
              {
                placement: 'Sizing solar battery storage for your home',
                alt: 'Sizing checklist graphic',
                aspectRatio: '16:9',
                prompt: 'Clean checklist visual for sizing a home battery.',
              },
            ],
            allowReopenPublished: true,
            revisionNote: 'Tightened title for clarity',
            model: 'claude-opus-4-6',
          },
        }),
      );
      expect(reopened.status).toBe('PENDING_REVIEW');
      expect(reopened.currentVersion).toBe(3);

      const postUpdateImages = await db.articleImage.findMany({
        where: { articleId },
        orderBy: { position: 'asc' },
      });
      expect(postUpdateImages).toHaveLength(2);
      expect(postUpdateImages[0]?.dataBase64).not.toBeNull();
      expect(postUpdateImages[1]?.dataBase64).toBeNull();

      // Rejecting the article blocks MCP from pulling it back into PENDING_REVIEW.
      await rejectArticle(db, admin, articleId, 'Out of scope');
      const blockedRevive = await client.callTool({
        name: 'update_article_draft',
        arguments: {
          articleId,
          title: 'Try to revive rejected',
          contentMarkdown: resolvedMarkdown,
          allowReopenPublished: true,
        },
      });
      expect(blockedRevive.isError).toBe(true);

      const audit = await db.auditLog.findFirstOrThrow({
        where: { entityId: articleId, action: 'article.draftedViaMcp' },
      });
      expect(audit.actorId).toBe(admin.id);
      expect(audit.actorType).toBe('mcp');
    });
  });

  it('supports overrideReason when intentionally saving a draft with failing critical checks', async () => {
    const site = await createSite(db, admin, {
      name: 'Override Blog',
      baseUrl: 'https://override.example.com',
      cmsType: 'WORDPRESS',
    });
    await upsertStyleGuide(db, admin, site.id, {
      systemPrompt: 'Write concise guides. Include a disclaimer.',
    });

    await withMcpClient(admin, async (client) => {
      const res = parseToolJson(
        await client.callTool({
          name: 'submit_article_draft',
          arguments: {
            siteId: site.id,
            keyword: 'solar battery storage',
            title: 'Solar Battery Storage Guide for Homeowners',
            slug: 'solar-battery-storage',
            metaDescription:
              'Learn how solar battery storage works, typical kWh sizing, and real payback tradeoffs for residential solar systems.',
            contentMarkdown: buildGoodMarkdown(),
            imagePrompt: GOOD_IMAGE_PROMPT,
            overrideReason:
              'Human reviewer will add site-specific legal disclaimer before approval.',
          },
        }),
      );
      expect(res.status).toBe('PENDING_REVIEW');
      const audit = await db.auditLog.findFirstOrThrow({
        where: { entityId: res.articleId as string, action: 'article.draftedViaMcp' },
      });
      expect((audit.metadata as Record<string, unknown>).overrideReason).toContain(
        'legal disclaimer',
      );
    });
  });

  it('enforces RBAC on MCP tool calls for VIEWER and EDITOR tokens', async () => {
    const site = await createSite(db, admin, {
      name: 'RBAC Blog',
      baseUrl: 'https://rbac.example.com',
      cmsType: 'WORDPRESS',
    });
    await upsertStyleGuide(db, admin, site.id, {
      systemPrompt: 'Write concise guides.',
    });

    await withMcpClient(viewer, async (client) => {
      const listRes = await client.callTool({ name: 'list_sites', arguments: {} });
      expect(listRes.isError).not.toBe(true);

      const addKw = await client.callTool({
        name: 'add_keywords',
        arguments: { siteId: site.id, terms: ['blocked'] },
      });
      expect(addKw.isError).toBe(true);

      const syncPosts = await client.callTool({
        name: 'sync_site_posts',
        arguments: { siteId: site.id, source: 'sitemap' },
      });
      expect(syncPosts.isError).toBe(true);
    });

    await withMcpClient(editor, async (client) => {
      const submit = await client.callTool({
        name: 'submit_article_draft',
        arguments: {
          siteId: site.id,
          keyword: 'editor cannot create',
          title: 'Blocked',
          slug: 'blocked',
          metaDescription: 'Blocked',
          contentMarkdown: buildGoodMarkdown(),
        },
      });
      expect(submit.isError).toBe(true);
    });
  });
});
