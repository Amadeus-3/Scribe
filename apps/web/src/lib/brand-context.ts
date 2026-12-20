import { cache } from 'react';
import { cookies } from 'next/headers';
import {
  listBrands,
  prisma,
  scopeFor,
  type Actor,
  type BrandDTO,
  type TenantScope,
} from '@scribe/core';

export const BRAND_COOKIE_NAME = 'scribe_brand_id';

export interface ActiveBrandContext {
  brands: BrandDTO[];
  activeBrand: BrandDTO | null;
  activeBrandId: string | null;
  /**
   * Always the actor's organisation, narrowed to the active brand when one is
   * picked. "All brands" is the whole organisation, never an unscoped query.
   */
  scope: TenantScope;
}

const loadBrandContext = cache(
  async (
    actorId: string,
    role: Actor['role'],
    organizationId: string,
  ): Promise<ActiveBrandContext> => {
    const actor: Actor = { id: actorId, role, organizationId };
    const [brands, cookieStore] = await Promise.all([listBrands(prisma, actor), cookies()]);
    const cookieBrandId = cookieStore.get(BRAND_COOKIE_NAME)?.value?.trim() || null;
    // `brands` only holds the actor's organisation, so a cookie naming another
    // organisation's brand finds nothing here and falls back to "All brands".
    const activeBrand = cookieBrandId
      ? (brands.find((brand) => brand.id === cookieBrandId) ?? null)
      : null;

    return {
      brands,
      activeBrand,
      activeBrandId: activeBrand?.id ?? null,
      scope: scopeFor(actor, activeBrand?.id),
    };
  },
);

/**
 * Resolves the active brand switcher selection from the `scribe_brand_id`
 * cookie against the brands the signed-in user may read (memoized per request).
 */
export async function getActiveBrandContext(actor: Actor): Promise<ActiveBrandContext> {
  return loadBrandContext(actor.id, actor.role, actor.organizationId);
}
