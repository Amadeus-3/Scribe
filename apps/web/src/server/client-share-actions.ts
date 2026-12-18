'use server';

import { revalidatePath } from 'next/cache';
import {
  applyClientRequest,
  createClientShare,
  prisma,
  replaceClientShareToken,
  revokeClientShare,
} from '@scribe/core';
import { requireActor } from '@/lib/session';
import { absoluteUrl } from '@/lib/app-url';
import { getActiveBrandContext } from '@/lib/brand-context';
import { str, toState, type FormState } from './form-state';
import { requestAssetWork } from './publish-events';

const SHARE_PAGE = '/calendar/share';
const COPY_NOW = 'Copy this link now. For safety it is not shown again.';

export async function createClientShareAction(
  _prev: FormState,
  formData: FormData,
): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { scope } = await getActiveBrandContext(actor);
    const { token } = await createClientShare(
      prisma,
      actor,
      {
        brandId: str(formData.get('brandId')),
        title: str(formData.get('title')),
        expiresInDays: str(formData.get('expiresInDays')),
        assetIds: formData.getAll('asset').map(String),
        articleIds: formData.getAll('article').map(String),
      },
      scope,
    );
    revalidatePath(SHARE_PAGE);
    return { ok: true, message: COPY_NOW, detail: absoluteUrl(`/client/${token}`) };
  } catch (e) {
    return toState('clientShare.create', e);
  }
}

export async function replaceClientShareAction(shareId: string): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { scope } = await getActiveBrandContext(actor);
    const { token } = await replaceClientShareToken(prisma, actor, shareId, scope);
    revalidatePath(SHARE_PAGE);
    return {
      ok: true,
      message: `${COPY_NOW} The old link no longer works.`,
      detail: absoluteUrl(`/client/${token}`),
    };
  } catch (e) {
    return toState('clientShare.replace', e);
  }
}

export async function revokeClientShareAction(shareId: string): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { scope } = await getActiveBrandContext(actor);
    await revokeClientShare(prisma, actor, shareId, scope);
    revalidatePath(SHARE_PAGE);
    return { ok: true, message: 'Link turned off.' };
  } catch (e) {
    return toState('clientShare.revoke', e);
  }
}

/** Accept a client's change request and have the piece rewritten with it. */
export async function applyClientRequestAction(assetId: string): Promise<FormState> {
  try {
    const actor = await requireActor();
    const { scope } = await getActiveBrandContext(actor);
    const { asset, organizationId, mode } = await applyClientRequest(prisma, actor, assetId, scope);
    await requestAssetWork({ organizationId, brandId: asset.brandId, assetId, mode });
    for (const path of [`/assets/${assetId}`, '/assets', '/inbox', '/calendar']) {
      revalidatePath(path);
    }
    return { ok: true, message: 'Writing a new version.' };
  } catch (e) {
    return toState('clientShare.apply', e);
  }
}
