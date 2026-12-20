import { describe, expect, it, vi } from 'vitest';
import type { Db } from '../db/types';
import {
  CrossTenantAccessError,
  articleWhere,
  assertArticleInScope,
  assertBrandInScope,
  assertKeywordInScope,
  assertSiteInScope,
  auditLogWhere,
  brandWhere,
  campaignWhere,
  keywordWhere,
  mediaAssetWhere,
  mediaFileWhere,
  resolveScope,
  scopeFor,
  siteWhere,
} from './scope';
import type { Actor } from '../auth/authorize';

describe('tenant where helpers', () => {
  it('never builds a filter without the organisation', () => {
    const scope = { organizationId: 'org_1' };
    expect(brandWhere(scope)).toEqual({ organizationId: 'org_1' });
    expect(siteWhere(scope)).toEqual({ brand: { organizationId: 'org_1' } });
    expect(articleWhere(scope)).toEqual({ site: { brand: { organizationId: 'org_1' } } });
    expect(keywordWhere(scope)).toEqual({ site: { brand: { organizationId: 'org_1' } } });
    expect(auditLogWhere(scope)).toEqual({ organizationId: 'org_1' });
    expect(mediaFileWhere(scope)).toEqual({ organizationId: 'org_1' });
    expect(mediaAssetWhere(scope)).toEqual({ brand: { organizationId: 'org_1' } });
    expect(campaignWhere(scope)).toEqual({ brand: { organizationId: 'org_1' } });
  });

  it('injects organizationId and brandId filters across models', () => {
    const scope = { organizationId: 'org_1', brandId: 'brand_1' };
    expect(brandWhere(scope)).toEqual({ organizationId: 'org_1', id: 'brand_1' });
    expect(siteWhere(scope)).toEqual({ brandId: 'brand_1', brand: { organizationId: 'org_1' } });
    expect(articleWhere(scope)).toEqual({
      site: { brandId: 'brand_1', brand: { organizationId: 'org_1' } },
    });
    expect(keywordWhere(scope)).toEqual({
      site: { brandId: 'brand_1', brand: { organizationId: 'org_1' } },
    });
    expect(auditLogWhere(scope)).toEqual({ organizationId: 'org_1', brandId: 'brand_1' });
  });
});

describe('tenant assertion helpers', () => {
  it('assertBrandInScope accepts matching org/brand and throws 404 on mismatch or missing', async () => {
    const db = {
      brand: {
        findUnique: vi.fn().mockResolvedValue({ id: 'brand_1', organizationId: 'org_1' }),
      },
    } as unknown as Db;

    await expect(
      assertBrandInScope(db, 'brand_1', { organizationId: 'org_1', brandId: 'brand_1' }),
    ).resolves.toEqual({ id: 'brand_1', organizationId: 'org_1' });

    await expect(
      assertBrandInScope(db, 'brand_1', { organizationId: 'org_1', brandId: 'brand_2' }),
    ).rejects.toMatchObject({
      name: 'CrossTenantAccessError',
      statusCode: 404,
    });
    await expect(
      assertBrandInScope(db, 'brand_1', { organizationId: 'org_2' }),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);

    const missingDb = { brand: { findUnique: vi.fn().mockResolvedValue(null) } } as unknown as Db;
    await expect(
      assertBrandInScope(missingDb, 'brand_1', { organizationId: 'org_1' }),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('assertSiteInScope rejects cross-brand and cross-org sites with 404', async () => {
    const db = {
      site: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'site_1',
          brandId: 'brand_1',
          brand: { organizationId: 'org_1' },
        }),
      },
    } as unknown as Db;

    await expect(
      assertSiteInScope(db, 'site_1', { organizationId: 'org_1', brandId: 'brand_1' }),
    ).resolves.toEqual({
      id: 'site_1',
      brandId: 'brand_1',
      organizationId: 'org_1',
    });
    await expect(
      assertSiteInScope(db, 'site_1', { organizationId: 'org_1', brandId: 'brand_2' }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      assertSiteInScope(db, 'site_1', { organizationId: 'org_2' }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('assertArticleInScope rejects cross-brand and cross-org articles with 404', async () => {
    const db = {
      article: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'art_1',
          siteId: 'site_1',
          site: { brandId: 'brand_1', brand: { organizationId: 'org_1' } },
        }),
      },
    } as unknown as Db;

    await expect(
      assertArticleInScope(db, 'art_1', { organizationId: 'org_1', brandId: 'brand_1' }),
    ).resolves.toEqual({
      id: 'art_1',
      siteId: 'site_1',
      brandId: 'brand_1',
      organizationId: 'org_1',
    });
    await expect(
      assertArticleInScope(db, 'art_1', { organizationId: 'org_1', brandId: 'brand_2' }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      assertArticleInScope(db, 'art_1', { organizationId: 'org_2' }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('assertKeywordInScope rejects cross-brand and cross-org keywords with 404', async () => {
    const db = {
      keyword: {
        findUnique: vi.fn().mockResolvedValue({
          id: 'kw_1',
          siteId: 'site_1',
          site: { brandId: 'brand_1', brand: { organizationId: 'org_1' } },
        }),
      },
    } as unknown as Db;

    await expect(
      assertKeywordInScope(db, 'kw_1', { organizationId: 'org_1', brandId: 'brand_1' }),
    ).resolves.toEqual({
      id: 'kw_1',
      siteId: 'site_1',
      brandId: 'brand_1',
      organizationId: 'org_1',
    });
    await expect(
      assertKeywordInScope(db, 'kw_1', { organizationId: 'org_1', brandId: 'brand_2' }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      assertKeywordInScope(db, 'kw_1', { organizationId: 'org_2' }),
    ).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});

describe('scope from the actor', () => {
  const actor: Actor = { id: 'u_1', role: 'ADMIN', organizationId: 'org_1' };

  it('always takes the organisation from the actor', () => {
    expect(scopeFor(actor)).toEqual({ organizationId: 'org_1' });
    expect(scopeFor(actor, 'brand_1')).toEqual({ organizationId: 'org_1', brandId: 'brand_1' });
    expect(resolveScope(actor)).toEqual({ organizationId: 'org_1' });
    expect(resolveScope(actor, { brandId: 'brand_1' })).toEqual({
      organizationId: 'org_1',
      brandId: 'brand_1',
    });
    expect(resolveScope(actor, { organizationId: 'org_1' })).toEqual({ organizationId: 'org_1' });
  });

  it('treats a narrowing that names another organisation as a 404 probe', () => {
    expect(() => resolveScope(actor, { organizationId: 'org_2' })).toThrow(CrossTenantAccessError);
    expect(() => resolveScope(actor, { organizationId: 'org_2', brandId: 'brand_x' })).toThrow(
      CrossTenantAccessError,
    );
  });
});
