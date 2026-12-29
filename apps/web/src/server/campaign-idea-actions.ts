'use server';

import { revalidatePath } from 'next/cache';
import { redirect } from 'next/navigation';
import {
  OpenRouterChatError,
  createCampaignFromIdea,
  dismissCampaignIdea,
  getOpenRouterApiKey,
  logger,
  markCampaignFailed,
  prisma,
  suggestCampaignIdeas,
} from '@scribe/core';
import { ideaFromForm } from '@/lib/idea-form';
import { requireActor } from '@/lib/session';
import { str, toState, type FormState } from './form-state';
import { requestArticleWork, requestCampaignWork } from './publish-events';

/** Ask for campaign ideas while the person waits. They are saved, never started. */
export async function suggestCampaignIdeasAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { created } = await suggestCampaignIdeas(
      prisma,
      actor,
      {
        brandId: str(formData.get('brandId')),
        goal: str(formData.get('goal')),
        language: str(formData.get('language')) || undefined,
      },
      { apiKey: await getOpenRouterApiKey(prisma, actor) },
    );
    revalidatePath('/campaigns');
    return {
      ok: true,
      message: `${created} ${created === 1 ? 'idea is' : 'ideas are'} ready below.`,
    };
  } catch (e) {
    if (e instanceof OpenRouterChatError) {
      logger.warn({ action: 'campaign.suggest', failure: e.failure }, 'AI suggestion failed');
      return { ok: false, error: e.message };
    }
    return toState('campaign.suggest', e);
  }
}

/** Create the campaign a person picked and edited, then ask for it to be written. */
export async function createCampaignFromIdeaAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  let campaignId: string;
  try {
    const actor = await requireActor();
    const { organizationId } = actor;
    const { campaign, articles } = await createCampaignFromIdea(
      prisma,
      actor,
      ideaFromForm(formData),
    );
    campaignId = campaign.id;

    // Each article is asked for on its own, so one failure does not hold up the
    // rest, and requestArticleWork gives back the keyword it could not send.
    const sent = await Promise.allSettled([
      requestCampaignWork({
        organizationId,
        brandId: campaign.brandId,
        campaignId,
        actorId: actor.id,
      }),
      ...articles.map((keyword) =>
        requestArticleWork(keyword, { organizationId, from: 'dashboard' }),
      ),
    ]);
    if (sent.some(({ status }) => status === 'rejected')) {
      await markCampaignFailed(
        prisma,
        actor,
        campaignId,
        'The campaign is saved, but the background worker could not be reached. In a minute, press “Create missing pieces”, and “Generate” next to each article.',
      );
    }
  } catch (e) {
    return toState('campaign.createFromIdea', e);
  }
  revalidatePath('/campaigns');
  revalidatePath('/assets');
  redirect(`/campaigns/${campaignId}`);
}

export async function dismissCampaignIdeaAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    await dismissCampaignIdea(prisma, actor, str(formData.get('suggestionId')));
    revalidatePath('/campaigns');
    return { ok: true };
  } catch (e) {
    return toState('campaign.dismissIdea', e);
  }
}
