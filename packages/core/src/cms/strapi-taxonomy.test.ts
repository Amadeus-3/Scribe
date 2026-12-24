import { describe, it, expect, vi } from 'vitest';
import {
  fetchStrapiCollection,
  resolveDocumentIdsBySlug,
  StrapiTaxonomyError,
} from './strapi-taxonomy';
import type { StrapiCredentials } from '../domain/site';

const credentials: StrapiCredentials = {
  cmsType: 'STRAPI',
  apiToken: 'strapi-token',
  apiBaseUrl: 'https://strapi.example.com',
  collectionApiId: 'articles',
  categoryApiId: 'categories',
  tagApiId: 'tags',
  fieldMap: {
    title: 'title',
    slug: 'slug',
    content: 'content',
    category: 'category',
    tags: 'tags',
  },
  contentFormat: 'MARKDOWN',
  publicationStatus: 'PUBLISHED',
};

describe('resolveDocumentIdsBySlug', () => {
  const entries = [
    { documentId: 'd1', name: 'Investing', slug: 'investing' },
    { documentId: 'd2', name: 'ETFS', slug: 'etfs' },
  ];

  it('maps slugs to documentIds in order, dropping unknown slugs', () => {
    expect(resolveDocumentIdsBySlug(entries, ['etfs', 'missing', 'investing'])).toEqual([
      'd2',
      'd1',
    ]);
  });

  it('returns an empty array when nothing matches', () => {
    expect(resolveDocumentIdsBySlug(entries, ['nope'])).toEqual([]);
  });
});

describe('fetchStrapiCollection', () => {
  it('requests name+slug and parses v5 flattened entries', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '',
      json: async () => ({
        data: [
          { id: 1, documentId: 'd1', name: 'Investing', slug: 'investing' },
          { id: 2, documentId: 'd2', name: 'ETFS', slug: 'etfs' },
          { id: 3, documentId: 'd3', name: null, slug: null },
        ],
      }),
    }));

    const result = await fetchStrapiCollection({
      baseUrl: 'https://public.example.com',
      credentials,
      pluralApiId: 'categories',
      fetchFn,
    });

    expect(result).toEqual([
      { documentId: 'd1', name: 'Investing', slug: 'investing' },
      { documentId: 'd2', name: 'ETFS', slug: 'etfs' },
    ]);
    expect(fetchFn).toHaveBeenCalledWith(
      expect.stringContaining('https://strapi.example.com/api/categories'),
      expect.objectContaining({
        method: 'GET',
        headers: expect.objectContaining({ Authorization: 'bearer strapi-token' }),
      }),
    );
  });

  it('refuses a private address instead of calling it', async () => {
    await expect(
      fetchStrapiCollection({
        baseUrl: 'https://x.example.com',
        credentials: { ...credentials, apiBaseUrl: 'http://127.0.0.1:1337' },
        pluralApiId: 'tags',
      }),
    ).rejects.toMatchObject({
      name: 'StrapiTaxonomyError',
      message: expect.stringMatching(/private or local address/),
      permanent: true,
    });
  });

  it('throws on a non-ok response', async () => {
    const fetchFn = vi.fn(async () => ({
      ok: false,
      status: 403,
      statusText: 'Forbidden',
      text: async () => 'denied',
      json: async () => ({}),
    }));
    await expect(
      fetchStrapiCollection({
        baseUrl: 'https://x.example.com',
        credentials,
        pluralApiId: 'tags',
        fetchFn,
      }),
    ).rejects.toMatchObject({ name: 'StrapiTaxonomyError', permanent: true });
  });

  it('reports an unreachable CMS as a taxonomy error', async () => {
    const fetchFn = vi.fn(async () => {
      throw new TypeError('fetch failed');
    });
    await expect(
      fetchStrapiCollection({
        baseUrl: 'https://x.example.com',
        credentials,
        pluralApiId: 'tags',
        fetchFn,
      }),
    ).rejects.toThrow(StrapiTaxonomyError);
  });

  it('gives up on a CMS that never answers', async () => {
    const fetchFn = vi.fn(
      (_url: string, init?: { signal?: AbortSignal }) =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    );
    await expect(
      fetchStrapiCollection({
        baseUrl: 'https://x.example.com',
        credentials,
        pluralApiId: 'tags',
        fetchFn,
        timeoutMs: 20,
      }),
    ).rejects.toThrow('Strapi tags fetch timed out after 20ms.');
  });

  it('gives up on a CMS that answers but never finishes sending', async () => {
    const fetchFn = vi.fn(async (_url: string, init?: { signal?: AbortSignal }) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '',
      json: () =>
        new Promise<never>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => reject(init.signal?.reason));
        }),
    }));
    await expect(
      fetchStrapiCollection({
        baseUrl: 'https://x.example.com',
        credentials,
        pluralApiId: 'categories',
        fetchFn,
        timeoutMs: 20,
      }),
    ).rejects.toThrow('Strapi categories fetch timed out after 20ms.');
  });
});
