'use server';

import { revalidatePath } from 'next/cache';
import {
  assertAiReady,
  moveEntry,
  planEntry,
  prisma,
  removeIdea,
  setAssetPosted,
  startEntry,
  type CalendarEntryRef,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { getActiveBrandContext } from '@/lib/brand-context';
import { str, toState, type FormState } from './form-state';
import { requestArticleWork, requestAssetWork } from './publish-events';

function refresh() {
  revalidatePath('/calendar');
  revalidatePath('/assets');
}

async function context() {
  const actor = await requireActor();
  const { scope } = await getActiveBrandContext(actor);
  return { actor, scope };
}

export async function planEntryAction(_prev: FormState, formData: FormData): Promise<FormState> {
  try {
    const { actor, scope } = await context();
    await planEntry(
      prisma,
      actor,
      {
        format: str(formData.get('format')),
        brandId: str(formData.get('brandId')),
        siteId: str(formData.get('siteId')),
        title: str(formData.get('title')),
        date: str(formData.get('date')),
        notes: str(formData.get('notes')),
        language: str(formData.get('language')) || 'en',
        formatProfiles: formData.getAll('formatProfiles').map(String),
      },
      scope,
    );
    refresh();
    return { ok: true, message: 'Added to the calendar.' };
  } catch (e) {
    return toState('calendar.plan', e);
  }
}

export async function moveEntryAction(
  ref: CalendarEntryRef,
  date: string | null,
): Promise<FormState> {
  try {
    const { actor, scope } = await context();
    await moveEntry(prisma, actor, ref, date, scope);
    refresh();
    return { ok: true };
  } catch (e) {
    return toState('calendar.move', e);
  }
}

/** Start writing one or several entries. Reports how far it got if one fails. */
export async function startEntriesAction(refs: CalendarEntryRef[]): Promise<FormState> {
  let started = 0;
  try {
    const { actor, scope } = await context();
    // Every article would fail the same way later, out of sight: say it now.
    if (refs.some((ref) => ref.type === 'article')) {
      await assertAiReady(prisma, actor.organizationId);
    }
    for (const ref of refs.slice(0, 60)) {
      const work = await startEntry(prisma, actor, ref, scope);
      if (work.type === 'article') {
        await requestArticleWork(work.keyword, {
          organizationId: actor.organizationId,
          from: 'calendar',
        });
      } else {
        const { organizationId, brandId, assetId, mode } = work;
        await requestAssetWork({ organizationId, brandId, assetId, mode });
      }
      started += 1;
    }
    refresh();
    return { ok: true, message: `Writing ${started} ${started === 1 ? 'piece' : 'pieces'}.` };
  } catch (e) {
    refresh();
    const state = toState('calendar.start', e);
    return started > 0
      ? { ok: false, error: `Started ${started} of ${refs.length}, then stopped: ${state.error}` }
      : state;
  }
}

export async function removeIdeaAction(ref: CalendarEntryRef): Promise<FormState> {
  try {
    const { actor, scope } = await context();
    await removeIdea(prisma, actor, ref, scope);
    refresh();
    return { ok: true };
  } catch (e) {
    return toState('calendar.remove', e);
  }
}

export async function setPostedAction(assetId: string, posted: boolean): Promise<FormState> {
  try {
    const { actor, scope } = await context();
    await setAssetPosted(prisma, actor, assetId, posted, scope);
    refresh();
    return { ok: true };
  } catch (e) {
    return toState('calendar.posted', e);
  }
}
