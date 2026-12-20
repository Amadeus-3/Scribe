import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import type { Actor } from '../auth/authorize';
import { createTestBrand, createTestUser, getTestPrisma, truncateAll } from '../test/db';
import { createScribeMcpServer } from './server';

/**
 * Cross-organisation isolation over MCP. A token belongs to one user in one
 * organisation; every tool must answer from that organisation only, and a
 * by-id tool naming another organisation's record gets the not-found answer.
 */

const db = getTestPrisma();

let adminA: Actor;
let adminB: Actor;
let brandA: string;
let brandB: string;
let siteA: string;
let siteB: string;
let keywordA: string;
let articleA: string;
let articleB: string;

async function withMcpClient<T>(actor: Actor, fn: (client: Client) => Promise<T>): Promise<T> {
  const server = createScribeMcpServer(db, actor, { appBaseUrl: 'http://localhost:4000' });
  const client = new Client({ name: 'tenancy-client', version: '1.0.0' });
  const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
  await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
  try {
    return await fn(client);
  } finally {
    await client.close();
    await server.close();
  }
}

type ToolResult = Awaited<ReturnType<Client['callTool']>>;

function toolText(result: ToolResult): string {
  const first = (result.content as Array<{ type: string; text?: string }>)[0];
  return first?.text ?? '';
}

function toolJson<T>(result: ToolResult): T {
  expect(result.isError).toBeFalsy();
  return JSON.parse(toolText(result)) as T;
}

/** A refused by-id call: an error whose text is the plain not-found answer. */
function expectNotFound(result: ToolResult, text: RegExp): void {
  expect(result.isError).toBe(true);
  expect(toolText(result)).toMatch(text);
}

async function seedOrg(organizationId: string, label: string) {
  const { actor } = await createTestUser(db, {
    email: `owner@${label}.test`,
    role: 'ADMIN',
    organizationId,
  });
  const brand = await createTestBrand(db, { organizationId, name: `${label} client` });
  const site = await db.site.create({
    data: { brandId: brand.id, name: `${label} blog`, baseUrl: `https://${label}.example.com` },
  });
  const keyword = await db.keyword.create({
    data: { siteId: site.id, term: `${label} topic`, status: 'DONE' },
  });
  const article = await db.article.create({
    data: {
      siteId: site.id,
      keywordId: keyword.id,
      title: `${label} article`,
      slug: `${label}-article`,
      contentMarkdown: `# ${label}\n\nBody.`,
      status: 'PENDING_REVIEW',
      currentVersion: 1,
    },
  });
  return { actor, brand, site, keyword, article };
}

beforeAll(() => db.$connect());
afterAll(() => db.$disconnect());

beforeEach(async () => {
  await truncateAll(db);
  const a = await seedOrg('org_a', 'agency-a');
  const b = await seedOrg('org_b', 'agency-b');
  adminA = a.actor;
  adminB = b.actor;
  brandA = a.brand.id;
  brandB = b.brand.id;
  siteA = a.site.id;
  siteB = b.site.id;
  keywordA = a.keyword.id;
  articleA = a.article.id;
  articleB = b.article.id;
  await db.review.create({
    data: {
      articleId: articleA,
      reviewerId: adminA.id,
      decision: 'CHANGES_REQUESTED',
      reason: 'A only',
    },
  });
});

describe('MCP tenancy', () => {
  it('list_sites, list_articles and list_brands answer from the caller’s organisation only', async () => {
    await withMcpClient(adminB, async (client) => {
      const sites = toolJson<{ sites: Array<{ id: string }> }>(
        await client.callTool({ name: 'list_sites', arguments: {} }),
      );
      expect(sites.sites.map((s) => s.id)).toEqual([siteB]);

      const articles = toolJson<{ articles: Array<{ id: string }> }>(
        await client.callTool({ name: 'list_articles', arguments: {} }),
      );
      expect(articles.articles.map((a) => a.id)).toEqual([articleB]);

      const brands = toolJson<{ brands: Array<{ id: string }> }>(
        await client.callTool({ name: 'list_brands', arguments: {} }),
      );
      expect(brands.brands.map((b) => b.id)).toEqual([brandB]);

      // Filtering by another organisation's site is a 404, not an empty page.
      expectNotFound(
        await client.callTool({ name: 'list_articles', arguments: { siteId: siteA } }),
        /Site not found/,
      );
    });

    // Organisation A still sees exactly its own.
    await withMcpClient(adminA, async (client) => {
      const sites = toolJson<{ sites: Array<{ id: string }> }>(
        await client.callTool({ name: 'list_sites', arguments: {} }),
      );
      expect(sites.sites.map((s) => s.id)).toEqual([siteA]);
      const brands = toolJson<{ brands: Array<{ id: string }> }>(
        await client.callTool({ name: 'list_brands', arguments: {} }),
      );
      expect(brands.brands.map((b) => b.id)).toEqual([brandA]);
    });
  });

  it('by-id tools treat another organisation’s records as missing and change nothing', async () => {
    await withMcpClient(adminB, async (client) => {
      expectNotFound(
        await client.callTool({ name: 'get_article', arguments: { articleId: articleA } }),
        /Article not found/,
      );
      expectNotFound(
        await client.callTool({ name: 'get_writing_brief', arguments: { articleId: articleA } }),
        /Article not found/,
      );
      expectNotFound(
        await client.callTool({ name: 'list_keywords', arguments: { siteId: siteA } }),
        /Site not found/,
      );
      expectNotFound(
        await client.callTool({
          name: 'add_keywords',
          arguments: { siteId: siteA, terms: ['planted by b'] },
        }),
        /Site not found/,
      );
      expectNotFound(
        await client.callTool({
          name: 'update_keyword',
          arguments: { keywordId: keywordA, priority: 999 },
        }),
        /Keyword not found/,
      );
      expectNotFound(
        await client.callTool({ name: 'preview_article', arguments: { articleId: articleA } }),
        /Article not found/,
      );
      expectNotFound(
        await client.callTool({
          name: 'edit_article_draft',
          arguments: { articleId: articleA, title: 'Taken over' },
        }),
        /Article not found/,
      );
      expectNotFound(
        await client.callTool({ name: 'score_article_seo', arguments: { articleId: articleA } }),
        /Article not found/,
      );
    });

    const article = await db.article.findUniqueOrThrow({ where: { id: articleA } });
    expect(article).toMatchObject({ title: 'agency-a article', currentVersion: 1 });
    const keyword = await db.keyword.findUniqueOrThrow({ where: { id: keywordA } });
    expect(keyword.priority).not.toBe(999);
    expect(await db.keyword.count({ where: { term: 'planted by b' } })).toBe(0);
    expect(await db.auditLog.count({ where: { actorId: adminB.id } })).toBe(0);
  });
});
