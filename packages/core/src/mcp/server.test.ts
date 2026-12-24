import { afterEach, describe, expect, it, vi } from 'vitest';
import { Prisma, type PrismaClient } from '@prisma/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { UserFacingError } from '../domain/user-facing-error';
import { logger } from '../observability/logger';
import { CrossTenantAccessError } from '../tenancy/scope';
import { createScribeMcpServer, MCP_RESOURCE_URIS, MCP_TOOL_NAMES } from './server';

describe('createScribeMcpServer (unit)', () => {
  it('exposes only read/sync/lint/draft/keyword tools and never exposes approve/publish/credential/user tools', () => {
    expect(MCP_TOOL_NAMES).toEqual([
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
    ]);

    for (const forbidden of ['settings', 'style_guide', 'styleguide']) {
      expect(MCP_TOOL_NAMES.some((name) => name.includes(forbidden))).toBe(false);
    }

    for (const toolName of MCP_TOOL_NAMES) {
      expect(toolName).not.toMatch(/approve|publish|reject|credential|secret|user|delete/i);
    }
  });

  it('connects over InMemoryTransport and lists tools, prompts, and guide resources', async () => {
    const fakeDb = {} as PrismaClient;
    const server = createScribeMcpServer(
      fakeDb,
      { id: 'u-admin', role: 'ADMIN', organizationId: 'org_default' },
      { appBaseUrl: 'http://localhost:4000' },
    );
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();

    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);

    try {
      const toolsResult = await client.listTools();
      expect(toolsResult.tools.map((t) => t.name)).toEqual([...MCP_TOOL_NAMES]);

      const promptsResult = await client.listPrompts();
      expect(promptsResult.prompts.map((p) => p.name)).toEqual([
        'write_seo_article',
        'revise_seo_article',
      ]);

      const resourcesResult = await client.listResources();
      expect(resourcesResult.resources.map((r) => r.uri)).toEqual([...MCP_RESOURCE_URIS]);

      const formulas = await client.readResource({ uri: 'scribe://docs/article-formulas' });
      const firstContent = formulas.contents[0];
      expect(firstContent && 'text' in firstContent ? firstContent.text : '').toContain('Article');
    } finally {
      await client.close();
      await server.close();
    }
  });
});

describe('errors shown to a connected AI app', () => {
  afterEach(() => vi.restoreAllMocks());

  /** What the app reads when the database call behind a tool throws `error`. */
  async function toolErrorText(error: unknown): Promise<string> {
    const fakeDb = {
      brand: { findMany: () => Promise.reject(error) },
    } as unknown as PrismaClient;
    const server = createScribeMcpServer(
      fakeDb,
      { id: 'u-admin', role: 'ADMIN', organizationId: 'org_default' },
      { appBaseUrl: 'http://localhost:4000' },
    );
    const client = new Client({ name: 'test-client', version: '1.0.0' });
    const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
    await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
    try {
      const result = await client.callTool({ name: 'list_brands', arguments: {} });
      expect(result.isError).toBe(true);
      return JSON.stringify(result.content);
    } finally {
      await client.close();
      await server.close();
    }
  }

  it.each([
    [
      'a database error',
      new Prisma.PrismaClientKnownRequestError('The column `User.internal` does not exist', {
        code: 'P2022',
        clientVersion: '6',
      }),
    ],
    [
      'a connection error',
      Object.assign(new Error('connect ECONNREFUSED internal-db:5432'), { code: 'ECONNREFUSED' }),
    ],
    ['a bug', new TypeError("Cannot read properties of undefined (reading 'internal')")],
    ['something that is not an error', 'internal'],
  ])('hides %s and logs it', async (_what, error) => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    const text = await toolErrorText(error);
    expect(text).toContain('Something went wrong');
    expect(text).not.toContain('internal');
    expect(log).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['a message written for people', new UserFacingError('Choose a brand first.')],
    ['a not-found answer', new CrossTenantAccessError('Brand not found.')],
    ['a rule the tool enforces', new Error('Archived articles cannot be edited.')],
  ])('passes on %s, so the app can correct itself', async (_what, error) => {
    const log = vi.spyOn(logger, 'error').mockImplementation(() => undefined);
    expect(await toolErrorText(error)).toContain(error.message);
    expect(log).not.toHaveBeenCalled();
  });
});
