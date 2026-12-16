import { cache } from 'react';
import { cookies } from 'next/headers';
import {
  listBrands,
  prisma,
  type Actor,
  type BrandDTO,
  type TenantScope,
} from '@scribe/core';

export const BRAND_COOKIE_NAME = 'scribe_brand_id';

export interface ActiveBrandContext {
  brands: BrandDTO[];
  activeBrand: BrandDTO | null;
  activeBrandId: string | null;
  scope: TenantScope | undefined;
}

const loadBrandContext = cache(
  async (actorId: string, role: Actor['role']): Promise<ActiveBrandContext> => {
    const [brands, cookieStore] = await Promise.all([
      listBrands(prisma, { id: actorId, role }),
      cookies(),
    ]);
    const cookieBrandId = cookieStore.get(BRAND_COOKIE_NAME)?.value?.trim() || null;
    const activeBrand = cookieBrandId
      ? (brands.find((brand) => brand.id === cookieBrandId) ?? null)
      : null;

    return {
      brands,
      activeBrand,
      activeBrandId: activeBrand?.id ?? null,
      scope: activeBrand
        ? { organizationId: activeBrand.organizationId, brandId: activeBrand.id }
        : undefined,
    };
  },
);

/**
 * Resolves the active brand switcher selection from the `scribe_brand_id`
 * cookie against the brands the signed-in user may read (memoized per request).
 */
export async function getActiveBrandContext(actor: Actor): Promise<ActiveBrandContext> {
  return loadBrandContext(actor.id, actor.role);
}
