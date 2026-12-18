import { describe, expect, it } from 'vitest';
import { scrubClientLinks } from './scrub-links';

describe('scrubClientLinks', () => {
  it('removes the secret wherever an address appears', () => {
    const secret = 'Ab3_'.repeat(10) + 'xyz';
    const event = {
      request: { url: `https://scribe.example.com/client/${secret}?x=1` },
      breadcrumbs: [
        { data: { to: `/api/client/${secret}/media/file_1` } },
        { data: { to: `/login?callbackUrl=%2Fclient%2F${secret}` } },
      ],
      message: 'Something failed',
    };
    const scrubbed = scrubClientLinks(event);
    expect(JSON.stringify(scrubbed)).not.toContain(secret);
    expect(scrubbed.request.url).toBe('https://scribe.example.com/client/[secret]?x=1');
    expect(scrubbed.message).toBe('Something failed');
  });

  it('copes with reports that refer to themselves', () => {
    const event: Record<string, unknown> = { url: `/client/${'a'.repeat(43)}` };
    event.self = event;
    expect(scrubClientLinks(event).url).toBe('/client/[secret]');
  });
});
