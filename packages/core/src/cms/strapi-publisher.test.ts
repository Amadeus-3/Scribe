import { describe, it, expect, vi } from 'vitest';
import {
  buildStrapiArticlePayload,
  buildStrapiCreateUrl,
  embedInlineImagesIntoMarkdown,
  publishToStrapi,
  type StrapiArticleInput,
} from './strapi-publisher';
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
    content: 'body',
    metaDescription: 'seoDescription',
    image: 'image',
    readTime: 'readTime',
    author: 'author',
    date: 'date',
    featured: 'featured',
    category: 'category',
    tags: 'tags',
  },
  contentFormat: 'HTML',
  publicationStatus: 'DRAFT',
};

const article: StrapiArticleInput = {
  title: 'How to Budget',
  slug: 'how-to-budget',
  metaDescription: 'A practical budgeting guide.',
  contentMarkdown: '# How to Budget',
  contentHtml: '<h1>How to Budget</h1>',
  image: {
    mimeType: 'image/png',
    dataBase64: 'aW1hZ2U=',
    filename: 'how-to-budget.png',
  },
  readTime: '4 min read',
  author: 'Jane Doe',
  date: '2026-06-12',
  featured: false,
};

describe('buildStrapiArticlePayload', () => {
  it('maps Plurafold article fields into configured Strapi field names', () => {
    expect(buildStrapiArticlePayload(credentials, article, 42)).toEqual({
      data: {
        title: 'How to Budget',
        slug: 'how-to-budget',
        body: '<h1>How to Budget</h1>',
        seoDescription: 'A practical budgeting guide.',
        image: 42,
        readTime: '4 min read',
        author: 'Jane Doe',
        date: '2026-06-12',
        featured: false,
      },
    });
  });

  it('can emit basic Strapi rich-text blocks', () => {
    expect(
      buildStrapiArticlePayload(
        { ...credentials, contentFormat: 'STRAPI_BLOCKS' },
        { ...article, contentMarkdown: 'First paragraph.\n\nSecond paragraph.' },
      ),
    ).toEqual({
      data: {
        title: 'How to Budget',
        slug: 'how-to-budget',
        body: [
          { type: 'paragraph', children: [{ type: 'text', text: 'First paragraph.' }] },
          { type: 'paragraph', children: [{ type: 'text', text: 'Second paragraph.' }] },
        ],
        seoDescription: 'A practical budgeting guide.',
        readTime: '4 min read',
        author: 'Jane Doe',
        date: '2026-06-12',
        featured: false,
      },
    });
  });

  it('connects category and tags by documentId (Strapi v5)', () => {
    const payload = buildStrapiArticlePayload(
      credentials,
      { ...article, categoryDocumentId: 'cat_1', tagDocumentIds: ['tag_a', 'tag_b'] },
      42,
    );
    expect(payload.data).toMatchObject({
      category: { connect: [{ documentId: 'cat_1' }] },
      tags: { connect: [{ documentId: 'tag_a' }, { documentId: 'tag_b' }] },
    });
  });

  it('omits relations when none are resolved', () => {
    const payload = buildStrapiArticlePayload(credentials, article, 42);
    expect(payload.data).not.toHaveProperty('category');
    expect(payload.data).not.toHaveProperty('tags');
  });
});

describe('embedInlineImagesIntoMarkdown', () => {
  const md = '# Title\n\nIntro.\n\n## Steps\n\nDo this.\n\n## Costs\n\nDetails.';

  it('inserts each image under its placement heading', () => {
    const out = embedInlineImagesIntoMarkdown(md, [
      { placement: 'Steps', alt: 'Flowchart', url: 'https://cdn/flow.png' },
    ]);
    expect(out).toContain('## Steps\n\n![Flowchart](https://cdn/flow.png)');
    expect(out).not.toContain('## Costs\n\n![Flowchart]');
  });

  it('appends images whose placement matches no heading', () => {
    const out = embedInlineImagesIntoMarkdown(md, [
      { placement: 'Nonexistent', alt: 'Chart', url: 'https://cdn/c.png' },
    ]);
    expect(out.trimEnd().endsWith('![Chart](https://cdn/c.png)')).toBe(true);
  });

  it('returns the markdown unchanged when there are no images', () => {
    expect(embedInlineImagesIntoMarkdown(md, [])).toBe(md);
  });

  it('inserts an image before the paragraph matching a quoted placement snippet', () => {
    const doc = [
      '## Principle 3: Keep Costs Low, Because Fees Compound Too',
      '',
      'Opening context here.',
      '',
      'The expense ratio is the yearly fee a fund takes out of your balance.',
    ].join('\n');
    const out = embedInlineImagesIntoMarkdown(doc, [
      {
        placement:
          "Immediately before the paragraph starting 'The expense ratio is the yearly fee a fund takes' in Principle 3",
        alt: 'Fee impact bar chart',
        url: 'https://cdn/fees.png',
      },
    ]);
    expect(out).toBe(
      [
        '## Principle 3: Keep Costs Low, Because Fees Compound Too',
        '',
        'Opening context here.',
        '',
        '![Fee impact bar chart](https://cdn/fees.png)',
        '',
        'The expense ratio is the yearly fee a fund takes out of your balance.',
      ].join('\n'),
    );
  });

  it('matches colon-prefixed headings like Principle 3', () => {
    const doc = [
      '## Principle 3: Keep Costs Low, Because Fees Compound Too',
      '',
      'Opening context here.',
    ].join('\n');
    const out = embedInlineImagesIntoMarkdown(doc, [
      {
        placement: 'Place inside Principle 3 below the heading',
        alt: 'Fee chart',
        url: 'https://cdn/fees.png',
      },
    ]);
    expect(out).toContain(
      '## Principle 3: Keep Costs Low, Because Fees Compound Too\n\n![Fee chart](https://cdn/fees.png)',
    );
  });

  it('places unmatched images before a trailing disclaimer rather than after it', () => {
    const doc = [
      '## Conclusion',
      '',
      'Final takeaway.',
      '',
      '**Disclaimer:** Educational content only.',
    ].join('\n');
    const out = embedInlineImagesIntoMarkdown(doc, [
      { placement: 'Unmatched section', alt: 'Chart', url: 'https://cdn/c.png' },
    ]);
    expect(out.indexOf('![Chart](https://cdn/c.png)')).toBeLessThan(out.indexOf('**Disclaimer:**'));
  });
});

describe('buildStrapiCreateUrl', () => {
  it('targets the configured collection and status', () => {
    expect(buildStrapiCreateUrl('https://strapi.example.com/', credentials)).toBe(
      'https://strapi.example.com/api/articles?status=draft',
    );
    expect(
      buildStrapiCreateUrl('https://public.example.com', {
        ...credentials,
        publicationStatus: 'PUBLISHED',
      }),
    ).toBe('https://strapi.example.com/api/articles?status=published');
  });
});

/** Answers like Strapi 5: a list for the address lookup, a file for an upload. */
function fakeStrapi({
  entries = [],
  lookupStatus = 200,
}: { entries?: unknown[]; lookupStatus?: number } = {}) {
  const fetchFn = vi.fn(async (url: string, init?: { method?: string; body?: unknown }) => {
    if (init?.method === undefined) {
      return Response.json({ data: entries }, { status: lookupStatus });
    }
    return Response.json(
      url.endsWith('/api/upload')
        ? [{ id: 42, url: '/uploads/image.png' }]
        : { data: { id: 7, documentId: 'doc_123', slug: 'how-to-budget' } },
    );
  });
  return {
    fetchFn,
    /** The create or update request, which is always the last one. */
    saved: () => {
      const [url, init] = fetchFn.mock.calls.at(-1) ?? [];
      const { data } = JSON.parse(String(init?.body)) as { data: Record<string, unknown> };
      return { url: url ?? '', method: init?.method, data };
    },
  };
}

describe('publishToStrapi', () => {
  it('posts to Strapi with a bearer token and returns the created id', async () => {
    const strapi = fakeStrapi();

    const result = await publishToStrapi({
      baseUrl: 'https://public.example.com',
      credentials,
      article,
      fetchFn: strapi.fetchFn,
    });

    expect(strapi.fetchFn).toHaveBeenCalledWith('https://strapi.example.com/api/upload', {
      method: 'POST',
      headers: { Authorization: 'bearer strapi-token', Accept: 'application/json' },
      body: expect.any(FormData),
      redirect: 'manual',
      signal: expect.any(AbortSignal),
    });
    expect(strapi.fetchFn).toHaveBeenLastCalledWith(
      'https://strapi.example.com/api/articles?status=draft',
      {
        method: 'POST',
        headers: {
          Authorization: 'bearer strapi-token',
          'Content-Type': 'application/json',
          Accept: 'application/json',
        },
        body: JSON.stringify(buildStrapiArticlePayload(credentials, article, 42)),
        redirect: 'manual',
        signal: expect.any(AbortSignal),
      },
    );
    expect(result).toMatchObject({ cmsPostId: 'doc_123', documentId: 'doc_123' });
  });

  it('gives the public address only for a post that is public', async () => {
    const publish = (publicationStatus: 'DRAFT' | 'PUBLISHED') =>
      publishToStrapi({
        baseUrl: 'https://public.example.com',
        articlePathPrefix: '/blog',
        credentials: { ...credentials, publicationStatus },
        article,
        fetchFn: fakeStrapi().fetchFn,
      });
    expect((await publish('PUBLISHED')).url).toBe('https://public.example.com/blog/how-to-budget');
    expect((await publish('DRAFT')).url).toBeNull();
  });

  it('asks for the locale in the address, where Strapi 5 reads it', async () => {
    for (const existingDocumentId of [null, 'doc_123']) {
      const strapi = fakeStrapi();
      await publishToStrapi({
        baseUrl: 'https://public.example.com',
        credentials: { ...credentials, locale: 'fr' },
        article,
        existingDocumentId,
        fetchFn: strapi.fetchFn,
      });
      expect(new URL(strapi.saved().url).searchParams.get('locale')).toBe('fr');
      expect(strapi.saved().data).not.toHaveProperty('locale');
    }
  });

  it('builds the HTML from the Markdown that was reviewed, not from an older copy', async () => {
    const strapi = fakeStrapi();
    await publishToStrapi({
      baseUrl: 'https://public.example.com',
      credentials,
      article: { ...article, contentMarkdown: '1. a\n\n2. b', contentHtml: '<ol><li>a</li></ol>' },
      fetchFn: strapi.fetchFn,
    });
    expect(strapi.saved().data.body).toBe('<ol>\n<li>a</li>\n<li>b</li>\n</ol>');
  });

  it('makes in-body images absolute and keeps brackets in their description', async () => {
    const withImage = {
      ...article,
      image: null,
      inlineImages: [{ mimeType: 'image/png', dataBase64: 'aW5saW5l', alt: 'Costs [2026]' }],
    };
    const send = async (contentFormat: 'HTML' | 'MARKDOWN') => {
      const strapi = fakeStrapi();
      await publishToStrapi({
        baseUrl: 'https://public.example.com',
        credentials: { ...credentials, contentFormat },
        article: withImage,
        fetchFn: strapi.fetchFn,
      });
      return strapi.saved().data.body;
    };
    expect(await send('HTML')).toContain(
      '<img src="https://strapi.example.com/uploads/image.png" alt="Costs [2026]" />',
    );
    expect(await send('MARKDOWN')).toContain(
      '![Costs \\[2026\\]](https://strapi.example.com/uploads/image.png)',
    );
  });

  describe('when a post already uses the address', () => {
    const attempt = new Date('2026-06-12T10:00:00Z');
    const entry = (over: Record<string, unknown> = {}) => ({
      documentId: 'doc_lost',
      title: article.title,
      slug: article.slug,
      createdAt: '2026-06-12T10:00:20Z',
      ...over,
    });
    const publish = (strapi: ReturnType<typeof fakeStrapi>, earlierAttempts: Date[] = []) =>
      publishToStrapi({
        baseUrl: 'https://public.example.com',
        credentials,
        article,
        earlierAttempts,
        fetchFn: strapi.fetchFn,
      });

    it('updates the post an earlier attempt created without hearing back', async () => {
      const strapi = fakeStrapi({ entries: [entry()] });
      await publish(strapi, [attempt]);
      expect(strapi.saved()).toMatchObject({
        method: 'PUT',
        url: expect.stringContaining('/api/articles/doc_lost?'),
      });
    });

    it('never touches a post that is not certainly ours', async () => {
      for (const [entries, attempts] of [
        [[entry()], []],
        [[entry({ title: 'Another post' })], [attempt]],
        [[entry({ createdAt: '2026-06-11T10:00:00Z' })], [attempt]],
        [[entry({ createdAt: '2026-06-12T12:00:00Z' })], [attempt]],
        [[entry({ createdAt: undefined })], [attempt]],
        [[entry(), entry({ documentId: 'doc_other' })], [attempt]],
      ]) {
        const strapi = fakeStrapi({ entries });
        await expect(publish(strapi, attempts as Date[])).rejects.toMatchObject({
          name: 'StrapiPublishError',
          message: expect.stringMatching(/already has a post with the address "how-to-budget"/),
          permanent: true,
        });
        // Only the lookup went out: no upload, no create, no update.
        expect(strapi.fetchFn).toHaveBeenCalledTimes(1);
      }
    });

    it('needs the check only when an earlier attempt may have created the post', async () => {
      const first = fakeStrapi({ lookupStatus: 403 });
      await publish(first);
      expect(first.saved().method).toBe('POST');

      const retry = fakeStrapi({ lookupStatus: 403 });
      await expect(publish(retry, [attempt])).rejects.toMatchObject({
        message: expect.stringMatching(/could not check/i),
        permanent: true,
      });
      expect(retry.fetchFn).toHaveBeenCalledTimes(1);
    });
  });

  it('updates the existing entry in place when given a documentId', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => '',
        json: async () => [{ id: 42 }],
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        text: async () => '',
        json: async () => ({ data: { id: 7, documentId: 'doc_123', slug: 'how-to-budget' } }),
      });

    const result = await publishToStrapi({
      baseUrl: 'https://public.example.com',
      credentials,
      article,
      existingDocumentId: 'doc_123',
      fetchFn,
    });

    expect(fetchFn).toHaveBeenNthCalledWith(
      2,
      'https://strapi.example.com/api/articles/doc_123?status=draft',
      expect.objectContaining({ method: 'PUT' }),
    );
    expect(result.cmsPostId).toBe('doc_123');
  });

  it('sends media fileInfo (clean name + alt text) for cover and in-body images', async () => {
    const articleWithImages: StrapiArticleInput = {
      ...article,
      image: {
        mimeType: 'image/png',
        dataBase64: 'aW1hZ2U=',
        filename: 'how-to-budget.png',
        alt: 'How to Budget hero',
      },
      contentMarkdown: '# How to Budget\n\n## Saving',
      inlineImages: [
        {
          mimeType: 'image/png',
          dataBase64: 'aW5saW5l',
          filename: 'how-to-budget-inline-0.png',
          alt: 'A jar of coins labelled savings',
          placement: 'Saving',
        },
      ],
    };

    const ok = (json: unknown) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '',
      json: async () => json,
    });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(ok({ data: [] })) // address lookup
      .mockResolvedValueOnce(ok([{ id: 10, url: '/uploads/cover.png' }])) // cover upload
      .mockResolvedValueOnce(ok([{ id: 11, url: '/uploads/inline.png' }])) // in-body upload
      .mockResolvedValueOnce(ok({ data: { id: 7, documentId: 'doc_123', slug: 'how-to-budget' } }));

    await publishToStrapi({
      baseUrl: 'https://public.example.com',
      credentials,
      article: articleWithImages,
      fetchFn,
    });

    const coverForm = fetchFn.mock.calls[1]?.[1]?.body as FormData;
    const inlineForm = fetchFn.mock.calls[2]?.[1]?.body as FormData;
    expect(JSON.parse(coverForm.get('fileInfo') as string)).toEqual({
      name: 'how-to-budget',
      alternativeText: 'How to Budget hero',
    });
    expect(JSON.parse(inlineForm.get('fileInfo') as string)).toEqual({
      name: 'how-to-budget-inline-0',
      alternativeText: 'A jar of coins labelled savings',
    });
  });

  it('includes uploaded inline images when contentFormat is HTML', async () => {
    const ok = (json: unknown) => ({
      ok: true,
      status: 200,
      statusText: 'OK',
      text: async () => '',
      json: async () => json,
    });
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce(ok({ data: [] })) // address lookup
      .mockResolvedValueOnce(ok([{ id: 11, url: 'https://cdn.example.com/inline.png' }]))
      .mockResolvedValueOnce(ok({ data: { id: 7, documentId: 'doc_123', slug: 'how-to-budget' } }));

    await publishToStrapi({
      baseUrl: 'https://public.example.com',
      credentials,
      article: {
        ...article,
        image: null,
        contentMarkdown: '# How to Budget\n\n## Saving\n\nSave **first**.',
        contentHtml: '<h1>How to Budget</h1>\n<h2>Saving</h2>\n<p>Save first.</p>',
        inlineImages: [
          {
            mimeType: 'image/png',
            dataBase64: 'aW5saW5l',
            alt: 'Savings chart',
            placement: 'Saving',
          },
        ],
      },
      fetchFn,
    });

    const createInit = fetchFn.mock.calls[2]?.[1] as { body: string };
    const sent = JSON.parse(createInit.body) as { data: { body: string } };
    expect(sent.data.body).toContain(
      '<img src="https://cdn.example.com/inline.png" alt="Savings chart" />',
    );
    expect(sent.data.body).toContain('<strong>first</strong>');
  });
});
