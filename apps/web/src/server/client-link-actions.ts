'use server';

import { revalidatePath } from 'next/cache';
import { after } from 'next/server';
import {
  CLIENT_FEEDBACK_QUIET_MS,
  getEnv,
  logger,
  notifyTeamOfClientFeedback,
  prisma,
  submitClientFeedback,
} from '@scribe/core';
import { str, toState, type FormState } from './form-state';

/**
 * PUBLIC: called by clients without an account. The token is the only
 * authority, and the service checks it. Keep dashboard actions out of this file.
 */
export async function submitClientFeedbackAction(
  token: string,
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const feedback = await submitClientFeedback(prisma, token, {
      itemId: str(formData.get('itemId')),
      version: str(formData.get('version')),
      decision: str(formData.get('decision')),
      clientName: str(formData.get('clientName')),
      comment: str(formData.get('comment')),
    });
    // Runs once the client has their answer, so a slow or broken mail server
    // never gets in their way. The inbox shows the request either way.
    after(async () => {
      try {
        await new Promise((resolve) => setTimeout(resolve, CLIENT_FEEDBACK_QUIET_MS));
        await notifyTeamOfClientFeedback(prisma, feedback, { appBaseUrl: getEnv().APP_BASE_URL });
      } catch (e) {
        logger.warn(
          { shareId: feedback.shareId, errorType: e instanceof Error ? e.name : typeof e },
          'could not email the team about client feedback',
        );
      }
    });
    revalidatePath('/client/[token]', 'page');
    revalidatePath('/calendar');
    revalidatePath('/inbox');
    return { ok: true };
  } catch (e) {
    return toState('client.feedback', e);
  }
}
