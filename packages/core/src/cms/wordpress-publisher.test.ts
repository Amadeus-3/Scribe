import { describe, expect, it, vi } from 'vitest';
import { WordPressCredentialsSchema } from '../domain/site';
import { fetchWordPressTaxonomy, publishToWordPress } from './wordpress-publisher';

const credentials = WordPressCredentialsSchema.parse({
  cmsType: 'WORDPRESS',
  apiBaseUrl: 'https://client.example',
  username: 'scribe',
  applicationPassword: 'abcd efgh ijkl',
  publicationStatus: 'PUBLISHED',
});

const article = {
  title: 'Tea & Coffee',
  slug: 'tea-and-coffee',
  metaDescription: 'A short comparison.',
  contentMarkdown: '## Taste\n\nBoth are good.',
};

const png = { mimeType: 'image/png', dataBase64: 'aGk=', filename: 'tea.png', alt: 'A cup' };

interface Call {
  method: string;
  path: string;
  query: URLSearchParams;
  headers: Record<string, string>;
  body: unknown;
}

/** A WordPress that answers from `routes` ("GET /posts") and remembers every call. */
function fakeWordPress(routes: Record<string, (call: Call) => Response | Promise<Response>> = {}) {
  const calls: Call[] = [];
  const fetchFn = vi.fn(
    async (
      url: string,
      init?: { method?: string; headers?: Record<string, string>; body?: string | FormData },
    ) => {
      const { pathname, searchParams } = new URL(url);
      const call: Call = {
        method: init?.method ?? 'GET',
        path: pathname.replace('/wp-json/wp/v2', ''),
        query: searchParams,
        headers: init?.headers ?? {},
        body: typeof init?.body === 'string' ? JSON.parse(init.body) : init?.body,
      };
      calls.push(call);
      const route = routes[`${call.method} ${call.path}`];
      if (route) return route(call);
      if (call.method === 'GET') return Response.json([]);
      if (call.path === '/media') {
        return Response.json({ id: 7, source_url: 'https://client.example/up/tea.png' });
      }
      return Response.json({
        id: 42,
        status: (call.body as { status: string }).status,
        link: 'https://client.example/2026/12/tea-and-coffee/',
      });
    },
  );
  return {
    calls,
    fetchFn,
    saves: () => calls.filter((c) => c.path.startsWith('/posts') && c.method === 'POST'),
  };
}

/** Our own post as WordPress lists it, unless told otherwise. */
const post = (extra: Record<string, unknown> = {}) => ({
  id: 42,
  status: 'publish',
  slug: 'tea-and-coffee',
  title: { raw: 'Tea & Coffee' },
  date_gmt: '2026-12-20T08:00:00',
  ...extra,
});

const refusal =
  (code: string, status: number, message = 'No.') =>
  () =>
    Response.json({ code, message, data: { status } }, { status });

const publish = (
  fetchFn: ReturnType<typeof fakeWordPress>['fetchFn'],
  extra: Partial<Parameters<typeof publishToWordPress>[0]> = {},
) =>
  publishToWordPress({
    baseUrl: 'https://client.example',
    credentials,
    article,
    fetchFn,
    ...extra,
  });

describe('publishToWordPress', () => {
  it('creates a live post as HTML and reports the address WordPress gave it', async () => {
    const wp = fakeWordPress();
    const result = await publish(wp.fetchFn);

    expect(wp.saves()).toHaveLength(1);
    expect(wp.saves()[0]).toMatchObject({
      path: '/posts',
      body: {
        title: 'Tea & Coffee',
        slug: 'tea-and-coffee',
        excerpt: 'A short comparison.',
        status: 'publish',
      },
    });
    expect((wp.saves()[0]?.body as { content: string }).content).toContain('<h2>Taste</h2>');
    expect(result).toMatchObject({
      cmsPostId: 'https://client.example/?p=42',
      url: 'https://client.example/2026/12/tea-and-coffee/',
    });
  });

  it('signs in with the username and application password', async () => {
    const wp = fakeWordPress();
    await publish(wp.fetchFn);
    const expected = `Basic ${Buffer.from('scribe:abcd efgh ijkl').toString('base64')}`;
    expect(wp.calls.every((call) => call.headers.Authorization === expected)).toBe(true);
  });

  it('saves a draft without a public address when the site is set to drafts', async () => {
    const wp = fakeWordPress();
    const result = await publish(wp.fetchFn, {
      credentials: { ...credentials, publicationStatus: 'DRAFT' },
    });
    expect(wp.saves()[0]?.body).toMatchObject({ status: 'draft' });
    expect(result.url).toBeNull();
  });

  it('never sends the password over an address without https', async () => {
    const wp = fakeWordPress();
    await expect(
      publish(wp.fetchFn, { credentials: { ...credentials, apiBaseUrl: 'http://client.example' } }),
    ).rejects.toMatchObject({ message: expect.stringMatching(/https/), permanent: true });
    expect(wp.fetchFn).not.toHaveBeenCalled();
  });

  it('works for WordPress in a subfolder, and when the admin address was pasted', async () => {
    const wp = fakeWordPress();
    const result = await publish(wp.fetchFn, {
      credentials: { ...credentials, apiBaseUrl: 'https://client.example/blog/wp-admin/' },
    });
    expect(
      wp.fetchFn.mock.calls.every(([url]) =>
        url.startsWith('https://client.example/blog/wp-json/wp/v2/'),
      ),
    ).toBe(true);
    expect(result.cmsPostId).toBe('https://client.example/blog/?p=42');
  });

  it('uploads the pictures with their descriptions and puts them in the post', async () => {
    const wp = fakeWordPress();
    await publish(wp.fetchFn, {
      article: { ...article, image: png, inlineImages: [{ ...png, placement: 'Taste' }] },
    });
    const uploads = wp.calls.filter((call) => call.path === '/media');
    expect(uploads).toHaveLength(2);
    const form = uploads[0]?.body as FormData;
    expect(form.get('alt_text')).toBe('A cup');
    expect(form.get('title')).toBe('tea');
    expect(wp.saves()[0]?.body).toMatchObject({
      featured_media: 7,
      content: expect.stringContaining('src="https://client.example/up/tea.png"'),
    });
  });

  it('connects the chosen category and tags, and skips ones WordPress does not have', async () => {
    const wp = fakeWordPress({
      'GET /categories': () => Response.json([{ id: 3, slug: 'drinks' }]),
      'GET /tags': () => Response.json([{ id: 9, slug: 'tea' }]),
    });
    await publish(wp.fetchFn, {
      article: { ...article, categorySlug: 'drinks', tagSlugs: ['tea', 'gone'] },
    });
    expect(wp.calls.find((call) => call.path === '/tags')?.query.get('slug')).toBe('tea,gone');
    expect(wp.saves()[0]?.body).toMatchObject({ categories: [3], tags: [9] });
  });

  describe('a post that was sent before', () => {
    const existingPostId = 'https://client.example/?p=42';

    it('is updated in place', async () => {
      const wp = fakeWordPress({
        'GET /posts/42': () => Response.json(post()),
      });
      await publish(wp.fetchFn, { existingPostId });
      expect(wp.saves().map((call) => call.path)).toEqual(['/posts/42']);
    });

    it('is found again when only http, https or www changed in the address', async () => {
      const wp = fakeWordPress({
        'GET /posts/42': () => Response.json(post()),
      });
      await publish(wp.fetchFn, { existingPostId: 'https://www.client.example/?p=42' });
      expect(wp.saves().map((call) => call.path)).toEqual(['/posts/42']);
    });

    it('is not looked for on another website, where the number belongs to another post', async () => {
      for (const other of ['https://old.example/?p=42', 'strapi-document-id', '42']) {
        const wp = fakeWordPress();
        await publish(wp.fetchFn, { existingPostId: other });
        expect(wp.saves().map((call) => call.path)).toEqual(['/posts']);
      }
    });

    it('is not confused with a post that got the same number on a rebuilt website', async () => {
      const wp = fakeWordPress({
        'GET /posts/42': () =>
          Response.json(post({ slug: 'our-team', title: { raw: 'Our team' }, date_gmt: null })),
      });
      await publish(wp.fetchFn, { existingPostId });
      expect(wp.saves().map((call) => call.path)).toEqual(['/posts']);
    });

    it('is still recognised when its title and address both changed since', async () => {
      const wp = fakeWordPress({
        'GET /posts/42': () =>
          Response.json(post({ slug: 'old-slug', title: { raw: 'Old title' }, date_gmt: null })),
      });
      await publish(wp.fetchFn, {
        existingPostId,
        lastSent: { title: 'Old title', slug: 'old-slug' },
      });
      expect(wp.saves().map((call) => call.path)).toEqual(['/posts/42']);
    });

    it("does not move to an address that somebody else's post uses", async () => {
      const wp = fakeWordPress({
        'GET /posts/42': () => Response.json(post({ slug: 'old-slug' })),
        'GET /posts': () => Response.json([post({ id: 8 })]),
      });
      await expect(publish(wp.fetchFn, { existingPostId })).rejects.toThrow(/already has a post/);
      expect(wp.saves()).toEqual([]);
    });

    it('is created again when it was deleted for good in WordPress', async () => {
      const wp = fakeWordPress({ 'GET /posts/42': refusal('rest_post_invalid_id', 404) });
      await publish(wp.fetchFn, { existingPostId });
      expect(wp.saves().map((call) => call.path)).toEqual(['/posts']);
    });

    it('is left alone when it is live and the site is set to drafts', async () => {
      const wp = fakeWordPress({
        'GET /posts/42': () => Response.json(post()),
      });
      await expect(
        publish(wp.fetchFn, {
          existingPostId,
          credentials: { ...credentials, publicationStatus: 'DRAFT' },
        }),
      ).rejects.toMatchObject({ message: expect.stringMatching(/already live/), permanent: true });
      expect(wp.saves()).toEqual([]);
    });
  });

  describe('an address that is already used', () => {
    const startedAt = new Date('2026-12-24T10:00:00Z');
    const taken = (title: string, date_gmt: string) =>
      fakeWordPress({
        'GET /posts': () => Response.json([post({ id: 8, title: { raw: title }, date_gmt })]),
      });

    it("is never overwritten when it is somebody else's post", async () => {
      const wp = taken('Another title', '2020-01-01T00:00:00');
      await expect(publish(wp.fetchFn)).rejects.toMatchObject({
        message: expect.stringMatching(/already has a post with the address "tea-and-coffee"/),
        permanent: true,
      });
      expect(wp.saves()).toEqual([]);
    });

    it('is ours when our earlier attempt created it and the answer got lost', async () => {
      const wp = taken('Tea &amp; Coffee', '2026-12-24T10:00:20');
      await publish(wp.fetchFn, { earlierAttempts: [startedAt] });
      expect(wp.saves().map((call) => call.path)).toEqual(['/posts/8']);
    });

    it('is seen even when the post is hidden from an Author, who may not edit it', async () => {
      // WordPress leaves such posts out of the list but still counts them.
      const wp = fakeWordPress({
        'GET /posts': () => Response.json([], { headers: { 'X-WP-Total': '1' } }),
      });
      await expect(publish(wp.fetchFn)).rejects.toMatchObject({
        message: expect.stringMatching(/already has a post/),
        permanent: true,
      });
      expect(wp.saves()).toEqual([]);
    });

    it('does not take our own live post offline when the site switched to drafts', async () => {
      const wp = taken('Tea & Coffee', '2026-12-24T10:00:20');
      await expect(
        publish(wp.fetchFn, {
          earlierAttempts: [startedAt],
          credentials: { ...credentials, publicationStatus: 'DRAFT' },
        }),
      ).rejects.toThrow(/already live/);
      expect(wp.saves()).toEqual([]);
    });

    it('is checked before any picture is uploaded', async () => {
      const wp = taken('Another title', '2020-01-01T00:00:00');
      await publish(wp.fetchFn, { article: { ...article, image: png } }).catch(() => undefined);
      expect(wp.calls.some((call) => call.path === '/media')).toBe(false);
    });
  });

  it('says what to fix when WordPress refuses, without showing the password', async () => {
    const cases = [
      [
        refusal('rest_cannot_create', 401, 'Sorry, not allowed.'),
        /username and application password/,
      ],
      [refusal('rest_cannot_create', 403, 'Sorry, not allowed.'), /Author or Editor/],
      [() => new Response('<html>Not found</html>', { status: 404 }), /Permalinks/],
    ] as const;
    for (const [answer, expected] of cases) {
      const wp = fakeWordPress({ 'POST /posts': answer });
      const error = await publish(wp.fetchFn).catch((e: unknown) => e);
      expect(error).toMatchObject({ message: expect.stringMatching(expected), permanent: true });
      expect(String(error)).not.toMatch(/abcd|<html>/);
    }
  });

  it('leaves an outage open to a retry', async () => {
    const wp = fakeWordPress({ 'POST /posts': () => new Response('', { status: 503 }) });
    await expect(publish(wp.fetchFn)).rejects.toMatchObject({ permanent: false });
  });

  it('does not pass on an address that is not a web address', async () => {
    const wp = fakeWordPress({
      'POST /posts': () =>
        Response.json({ id: 42, status: 'publish', link: 'javascript:alert(1)' }),
    });
    await expect(publish(wp.fetchFn)).rejects.toThrow(/does not understand/);
  });
});

describe('fetchWordPressTaxonomy', () => {
  it('lists names as people read them, in alphabetical order', async () => {
    const wp = fakeWordPress({
      'GET /categories': () =>
        Response.json([
          { name: 'Tea &amp; Coffee', slug: 'tea-coffee' },
          { name: 'Bikes', slug: 'bikes' },
        ]),
    });
    await expect(
      fetchWordPressTaxonomy({
        baseUrl: 'https://client.example',
        credentials,
        taxonomy: 'categories',
        fetchFn: wp.fetchFn,
      }),
    ).resolves.toEqual([
      { name: 'Bikes', slug: 'bikes' },
      { name: 'Tea & Coffee', slug: 'tea-coffee' },
    ]);
  });
});
