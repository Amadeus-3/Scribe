import * as Sentry from '@sentry/node';
import { getEnv, logger, sendFailureAlert } from '@scribe/core';
import { inngest } from '../inngest/client';

export const FAILURE_ALERT_CONFIG = { id: 'failure-alert', retries: 0 as const };

/**
 * Runs once for every job, in the worker or the renderer, that has used up its
 * retries. Inngest catches those errors itself, so without this nobody hears of
 * a draft, publish or render that failed.
 */
export const failureAlert = inngest.createFunction(
  FAILURE_ALERT_CONFIG,
  { event: 'inngest/function.failed' },
  async ({ event, step }) => {
    const failure = {
      job: event.data.function_id,
      error: event.data.error.message,
      runId: event.data.run_id,
    };
    // Its own failure would otherwise call it again, forever.
    if (failure.job.endsWith(FAILURE_ALERT_CONFIG.id)) return { sent: false };
    return step.run('alert', async () => {
      logger.error(failure, 'background job failed');
      Sentry.captureMessage(`${failure.job} failed: ${failure.error}`, 'error');
      return { sent: await sendFailureAlert(failure, { webhookUrl: getEnv().ALERT_WEBHOOK_URL }) };
    });
  },
);
