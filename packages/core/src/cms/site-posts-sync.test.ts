import { describe, expect, it } from 'vitest';
import { StrapiCredentialsSchema } from '../domain/site';
import { fetchSitemapPosts, fetchStrapiPublishedPosts } from './site-posts-sync';

describe('fetchStrapiPublishedPosts', () => {
  it('paginates Strapi published entries and maps canonical site URLs', async () => {
    const credentials = StrapiCredentialsSchema.parse({
      cmsType: 'STRAPI',
      apiToken: 'tok_test',
      collectionApiId: 'articles',
    });

    const pages: Record<string, unknown> = {
      '1': {
        data: [
          { documentId: 'doc_1', title: 'Irregular Income Budget', slug: 'irregular-income-budget' },
        ],
        meta: { pagination: { page: 1, pageCount: 2 } },
      },
      '2': {
        data: [{ documentId: 'doc_2', title: 'Emergency Fund Tiers', slug: 'emergency-fund-tiers' }],
        meta: { pagination: { page: 2, pageCount: 2 } },
      },
    };

    const posts = await fetchStrapiPublishedPosts({
      baseUrl: 'https://wiselyrich.com',
      articlePathPrefix: '/blog',
      credentials,
      fetchFn: async (url) => {
        const page = new URL(url).searchParams.get('pagination[page]') ?? '1';
        return {
          ok: true,
          status: 200,
          statusText: 'OK',
          json: async () => pages[page],
          text: async () => JSON.stringify(pages[page]),
        };
      },
    });

    expect(posts).toEqual([
      {
        url: 'https://wiselyrich.com/blog/irregular-income-budget',
        slug: 'irregular-income-budget',
        title: 'Irregular Income Budget',
        source: 'strapi',
        externalId: 'doc_1',
      },
      {
        url: 'https://wiselyrich.com/blog/emergency-fund-tiers',
        slug: 'emergency-fund-tiers',
        title: 'Emergency Fund Tiers',
        source: 'strapi',
        externalId: 'doc_2',
      },
    ]);
  });
});

describe('fetchSitemapPosts', () => {
  const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

  it('parses sitemapindex + urlset and filters by site host and articlePathPrefix', async () => {
    const xmlByUrl: Record<string, string> = {
      'https://wiselyrich.com/sitemap.xml': `
        <sitemapindex>
          <sitemap><loc>https://wiselyrich.com/sitemap-posts.xml</loc></sitemap>
        </sitemapindex>
      `,
      'https://wiselyrich.com/sitemap-posts.xml': `
        <urlset>
          <url><loc>https://wiselyrich.com/blog</loc></url>
          <url><loc>https://wiselyrich.com/about</loc></url>
          <url><loc>https://wiselyrich.com/blog/50-30-20-budget-rule</loc></url>
          <url><loc>https://other.example.com/blog/ignored</loc></url>
        </urlset>
      `,
    };

    const posts = await fetchSitemapPosts({
      baseUrl: 'https://wiselyrich.com',
      articlePathPrefix: '/blog',
      resolveHost: publicDns,
      fetchFn: async (url) => ({
        ok: true,
        status: 200,
        statusText: 'OK',
        json: async () => ({}),
        text: async () => xmlByUrl[url] ?? '',
      }),
    });

    expect(posts).toEqual([
      {
        url: 'https://wiselyrich.com/blog/50-30-20-budget-rule',
        slug: '50-30-20-budget-rule',
        title: '50 30 20 Budget Rule',
        source: 'sitemap',
        externalId: null,
      },
    ]);
  });

  it('blocks private / localhost SSRF targets', async () => {
    await expect(
      fetchSitemapPosts({
        baseUrl: 'http://127.0.0.1:8080',
        articlePathPrefix: '/blog',
        resolveHost: async () => [{ address: '127.0.0.1', family: 4 }],
      }),
    ).rejects.toThrow(/private or local/i);
  });
});
