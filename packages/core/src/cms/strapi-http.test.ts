import { describe, expect, it, vi } from 'vitest';
import { createStrapiFetch, requestStrapi } from './strapi-http';

const publicDns = async () => [{ address: '93.184.216.34', family: 4 }];

const call = (response: Response | Error, timeoutMs = 1_000) =>
  requestStrapi({
    action: 'Strapi publish',
    apiToken: 'secret-token',
    timeoutMs,
    send: async () => {
      if (response instanceof Error) throw response;
      return response;
    },
  });

describe('createStrapiFetch', () => {
  it('refuses private addresses with a reason, before any request leaves', async () => {
    const fetchFn = vi.fn();
    for (const [url, resolveHost] of [
      ['http://127.0.0.1:1337/api/articles', publicDns],
      ['http://localhost:1337/api/articles', publicDns],
      ['https://cms.internal/api/articles', async () => [{ address: '10.0.0.5', family: 4 }]],
    ] as const) {
      await expect(createStrapiFetch({ resolveHost, fetchFn })(url)).rejects.toMatchObject({
        message: expect.stringMatching(/private or local address/),
        permanent: true,
      });
    }
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('says when the host does not exist, and leaves that open to a retry', async () => {
    const resolveHost = async () => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND cms.test'), { code: 'ENOTFOUND' });
    };
    await expect(createStrapiFetch({ resolveHost })('https://cms.test/api')).rejects.toMatchObject({
      message: expect.stringMatching(/Could not find cms\.test/),
      permanent: false,
    });
  });

  it('never follows a redirect by itself', async () => {
    const fetchFn = vi.fn(async () => new Response('{}'));
    await createStrapiFetch({ resolveHost: publicDns, fetchFn })('https://cms.test/api', {
      redirect: 'follow',
    });
    expect(fetchFn).toHaveBeenCalledWith(
      'https://cms.test/api',
      expect.objectContaining({ redirect: 'manual' }),
    );
  });
});

describe('requestStrapi', () => {
  it('marks refusals permanent and outages worth retrying', async () => {
    for (const status of [301, 400, 401, 403, 404, 413]) {
      await expect(call(new Response('', { status }))).rejects.toMatchObject({
        status,
        permanent: true,
      });
    }
    for (const status of [408, 429, 500, 503]) {
      await expect(call(new Response('', { status }))).rejects.toMatchObject({
        status,
        permanent: false,
      });
    }
    await expect(call(new TypeError('fetch failed'))).rejects.toMatchObject({ permanent: false });
  });

  it("passes on Strapi's own explanation, not an HTML error page or the token", async () => {
    await expect(
      call(Response.json({ error: { message: 'Invalid key body' } }, { status: 400 })),
    ).rejects.toThrow('Strapi publish failed (400): Invalid key body');

    const error = await call(new Response('<html>Not found</html>', { status: 404 })).catch(
      (e: Error) => e.message,
    );
    expect(error).toMatch(/collection API ID/);
    expect(error).not.toMatch(/<html>|secret-token/);
  });

  it('recognises an address that is not Strapi', async () => {
    await expect(call(new Response('<html>My blog</html>'))).rejects.toMatchObject({
      message: expect.stringMatching(/not from Strapi/),
      permanent: true,
    });
  });
});
