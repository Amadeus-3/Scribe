import { describe, expect, it, vi } from 'vitest';
import {
  assertPublicHttpUrl,
  collectPublicSiteContext,
  extractReadableTextFromHtml,
  fetchPublicUrl,
} from './public-site-context';

describe('extractReadableTextFromHtml', () => {
  it('removes scripts, styles, tags, and common entities', () => {
    expect(
      extractReadableTextFromHtml(
        '<html><style>.x{}</style><script>alert(1)</script><h1>Wisely &amp; Rich</h1><p>Build&nbsp;wealth.</p></html>',
      ),
    ).toBe('Wisely & Rich Build wealth.');
  });
});

describe('assertPublicHttpUrl', () => {
  it('rejects private, bracketed IPv6, IPv4-mapped IPv6, CGNAT, and localhost URLs', async () => {
    await expect(assertPublicHttpUrl('http://localhost:3000')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://127.0.0.1')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://192.168.1.10')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://100.64.0.1')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://224.0.0.1')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://[::1]:8080')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://[::ffff:127.0.0.1]')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://[::ffff:169.254.169.254]')).rejects.toThrow();
    await expect(assertPublicHttpUrl('http://[::ffff:7f00:1]')).rejects.toThrow();
  });

  it('rejects hostnames that resolve to private IPv6 or IPv4-mapped IPv6 addresses', async () => {
    for (const address of ['fe80::1', 'fc00::1', '::ffff:10.0.0.5', '64:ff9b::10.0.0.1']) {
      await expect(
        assertPublicHttpUrl('https://internal.example', async () => [{ address, family: 6 }]),
      ).rejects.toThrow();
    }
  });

  it('accepts public HTTP URLs after host resolution', async () => {
    await expect(
      assertPublicHttpUrl('https://example.com', async () => [
        { address: '93.184.216.34', family: 4 },
      ]),
    ).resolves.toMatchObject({ hostname: 'example.com' });
  });
});

describe('fetchPublicUrl', () => {
  const publicDns = async (hostname: string) => {
    if (hostname === 'internal.example') {
      return [{ address: '10.0.0.5', family: 4 }];
    }
    return [{ address: '93.184.216.34', family: 4 }];
  };

  it('follows public -> public redirects with manual redirect mode', async () => {
    const fetchFn = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 302,
        statusText: 'Found',
        headers: { get: (name: string) => (name === 'location' ? 'https://cdn.example/about' : null) },
        text: async () => '',
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        statusText: 'OK',
        headers: { get: (name: string) => (name === 'content-type' ? 'text/html' : null) },
        text: async () => '<p>Final public page</p>',
      });

    const result = await fetchPublicUrl({
      url: 'https://blog.example/',
      fetchFn,
      resolveHost: publicDns,
    });

    expect(fetchFn).toHaveBeenCalledTimes(2);
    expect(fetchFn.mock.calls[0]?.[1]?.redirect).toBe('manual');
    expect(result).toMatchObject({
      finalUrl: 'https://cdn.example/about',
      status: 200,
      text: '<p>Final public page</p>',
    });
  });

  it('blocks public -> private redirects before fetching the private target', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 302,
      statusText: 'Found',
      headers: {
        get: (name: string) =>
          name === 'location' ? 'http://169.254.169.254/latest/meta-data/' : null,
      },
      text: async () => '',
    });

    await expect(
      fetchPublicUrl({
        url: 'https://blog.example/',
        fetchFn,
        resolveHost: publicDns,
      }),
    ).rejects.toThrow(/Private or local/);
    expect(fetchFn).toHaveBeenCalledTimes(1);

    const dnsRedirectFetch = vi.fn().mockResolvedValueOnce({
      ok: false,
      status: 302,
      statusText: 'Found',
      headers: {
        get: (name: string) => (name === 'location' ? 'https://internal.example/secret' : null),
      },
      text: async () => '',
    });

    await expect(
      fetchPublicUrl({
        url: 'https://blog.example/',
        fetchFn: dnsRedirectFetch,
        resolveHost: publicDns,
      }),
    ).rejects.toThrow(/Private or local/);
    expect(dnsRedirectFetch).toHaveBeenCalledTimes(1);
  });

  it('rejects redirect chains exceeding maxRedirects', async () => {
    const fetchFn = vi.fn().mockResolvedValue({
      ok: false,
      status: 302,
      statusText: 'Found',
      headers: { get: (name: string) => (name === 'location' ? 'https://blog.example/next' : null) },
      text: async () => '',
    });

    await expect(
      fetchPublicUrl({
        url: 'https://blog.example/start',
        fetchFn,
        resolveHost: publicDns,
        maxRedirects: 2,
      }),
    ).rejects.toThrow(/Too many redirects/);
    expect(fetchFn).toHaveBeenCalledTimes(3);
  });

  it('rejects responses whose Content-Length exceeds maxBytes', async () => {
    const cancel = vi.fn(async () => {});
    const fetchFn = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: (name: string) => (name === 'content-length' ? '2048' : 'text/html') },
      body: { cancel } as unknown as ReadableStream<Uint8Array>,
      text: async () => 'x'.repeat(2048),
    });

    await expect(
      fetchPublicUrl({
        url: 'https://blog.example/',
        fetchFn,
        resolveHost: publicDns,
        maxBytes: 1024,
      }),
    ).rejects.toThrow(/maximum allowed size/);
    expect(cancel).toHaveBeenCalled();
  });

  it('cancels and rejects streaming responses exceeding maxBytes without reading past the limit', async () => {
    let chunksServed = 0;
    const cancelSpy = vi.fn();
    const stream = new ReadableStream<Uint8Array>(
      {
        pull(controller) {
          chunksServed += 1;
          controller.enqueue(new Uint8Array(600).fill(65));
        },
        cancel() {
          cancelSpy();
        },
      },
      { highWaterMark: 0 },
    );

    const fetchFn = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: (name: string) => (name === 'content-type' ? 'text/html' : null) },
      body: stream,
      text: async () => '',
    });

    await expect(
      fetchPublicUrl({
        url: 'https://blog.example/',
        fetchFn,
        resolveHost: publicDns,
        maxBytes: 1000,
      }),
    ).rejects.toThrow(/maximum allowed size/);
    expect(cancelSpy).toHaveBeenCalledTimes(1);
    expect(chunksServed).toBe(2);
  });

  it('rejects fallback text() responses exceeding maxBytes', async () => {
    const fetchFn = vi.fn().mockResolvedValueOnce({
      ok: true,
      status: 200,
      statusText: 'OK',
      headers: { get: (name: string) => (name === 'content-type' ? 'text/html' : null) },
      text: async () => 'a'.repeat(500),
    });

    await expect(
      fetchPublicUrl({
        url: 'https://blog.example/',
        fetchFn,
        resolveHost: publicDns,
        maxBytes: 100,
      }),
    ).rejects.toThrow(/maximum allowed size/);
  });
});

describe('collectPublicSiteContext', () => {
  it('collects bounded text from common public pages', async () => {
    const fetchFn = vi.fn(async (url: string) => ({
      ok: url.endsWith('/') || url.endsWith('/about'),
      status: 200,
      statusText: 'OK',
      headers: { get: () => 'text/html' },
      text: async () =>
        '<main><h1>Wisely Rich</h1><p>Personal finance articles for practical investors and savers who want clear money decisions, useful examples, and long-term wealth building guidance.</p></main>',
    }));

    const context = await collectPublicSiteContext({
      baseUrl: 'https://blog.example',
      fetchFn,
      resolveHost: async () => [{ address: '93.184.216.34', family: 4 }],
    });

    expect(fetchFn).toHaveBeenCalled();
    expect(context.pages).toHaveLength(2);
    expect(context.combinedText).toContain('Personal finance articles');
  });
});
