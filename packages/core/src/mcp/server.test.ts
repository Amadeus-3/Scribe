import { describe, expect, it } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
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
