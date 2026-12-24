import { describe, expect, it, vi } from 'vitest';
import { sendFailureAlert } from './failure-alert';

const failure = { job: 'scribe-publish-run', error: 'Strapi said 503', runId: 'run_1' };
const ok = () => vi.fn<typeof fetch>(async () => new Response('ok'));

describe('sendFailureAlert', () => {
  it('posts what failed and why, in the fields Slack and Discord read', async () => {
    const fetchFn = ok();
    await expect(
      sendFailureAlert(failure, { webhookUrl: 'https://hooks.example.com/x', fetchFn }),
    ).resolves.toBe(true);
    const body = JSON.parse(String(fetchFn.mock.calls[0]?.[1]?.body)) as Record<string, string>;
    expect(body.text).toContain('publish-run');
    expect(body.text).toContain('Strapi said 503');
    expect(body.text).toContain('run_1');
    expect(body.content).toBe(body.text);
  });

  it('does nothing without a webhook', async () => {
    const fetchFn = ok();
    await expect(sendFailureAlert(failure, { webhookUrl: undefined, fetchFn })).resolves.toBe(
      false,
    );
    expect(fetchFn).not.toHaveBeenCalled();
  });

  it('never throws, so a broken webhook cannot raise an alert about itself', async () => {
    const fetchFn = vi.fn<typeof fetch>().mockRejectedValue(new TypeError('fetch failed'));
    await expect(
      sendFailureAlert(failure, { webhookUrl: 'https://hooks.example.com/x', fetchFn }),
    ).resolves.toBe(false);
  });

  it('cuts a very long error', async () => {
    const fetchFn = ok();
    await sendFailureAlert(
      { ...failure, error: 'x'.repeat(5000) },
      { webhookUrl: 'https://hooks.example.com/x', fetchFn },
    );
    // Discord refuses messages over 2000 characters.
    expect(String(fetchFn.mock.calls[0]?.[1]?.body).length).toBeLessThan(1900);
  });
});
