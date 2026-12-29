import { logger } from '../observability/logger';

const TIMEOUT_MS = 10_000;
/** Discord refuses messages over 2000 characters. */
const MAX_ERROR_LENGTH = 600;

/**
 * Tell the owner that a background job failed for good. Posts to the webhook in
 * ALERT_WEBHOOK_URL (Slack, Discord or anything that takes the same JSON).
 *
 * Never throws: an alert that fails must not become a failed job with an alert
 * of its own.
 */
export async function sendFailureAlert(
  failure: { job: string; error: string; runId: string },
  options: { webhookUrl: string | undefined; fetchFn?: typeof fetch },
): Promise<boolean> {
  if (!options.webhookUrl) return false;
  const text = `Plurafold: ${failure.job} failed. ${failure.error.slice(0, MAX_ERROR_LENGTH)} (Inngest run ${failure.runId})`;
  try {
    const response = await (options.fetchFn ?? fetch)(options.webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // Slack reads `text`, Discord reads `content`.
      body: JSON.stringify({ text, content: text }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) logger.warn({ status: response.status }, 'failure alert was refused');
    return response.ok;
  } catch (e) {
    logger.warn({ error: e instanceof Error ? e.name : 'unknown' }, 'failure alert was not sent');
    return false;
  }
}
