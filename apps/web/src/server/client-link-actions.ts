'use server';

import { revalidatePath } from 'next/cache';
import { prisma, submitClientFeedback } from '@scribe/core';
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
    await submitClientFeedback(prisma, token, {
      itemId: str(formData.get('itemId')),
      version: str(formData.get('version')),
      decision: str(formData.get('decision')),
      clientName: str(formData.get('clientName')),
      comment: str(formData.get('comment')),
    });
    revalidatePath('/client/[token]', 'page');
    revalidatePath('/calendar');
    revalidatePath('/inbox');
    return { ok: true };
  } catch (e) {
    return toState('client.feedback', e);
  }
}
