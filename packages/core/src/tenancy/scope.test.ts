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
  keywordWhere,
  siteWhere,
} from './scope';

describe('tenant where helpers', () => {
  it('builds empty filters when scope is omitted', () => {
    expect(brandWhere()).toEqual({});
    expect(siteWhere()).toEqual({});
    expect(articleWhere()).toEqual({});
    expect(keywordWhere()).toEqual({});
    expect(auditLogWhere()).toEqual({});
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

    await expect(assertBrandInScope(db, 'brand_1', { organizationId: 'org_1', brandId: 'brand_1' }))
      .resolves.toEqual({ id: 'brand_1', organizationId: 'org_1' });

    await expect(assertBrandInScope(db, 'brand_1', { brandId: 'brand_2' })).rejects.toMatchObject({
      name: 'CrossTenantAccessError',
      statusCode: 404,
    });
    await expect(assertBrandInScope(db, 'brand_1', { organizationId: 'org_2' })).rejects.toBeInstanceOf(
      CrossTenantAccessError,
    );

    const missingDb = { brand: { findUnique: vi.fn().mockResolvedValue(null) } } as unknown as Db;
    await expect(assertBrandInScope(missingDb, 'brand_1')).rejects.toMatchObject({ statusCode: 404 });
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

    await expect(assertSiteInScope(db, 'site_1', { brandId: 'brand_1' })).resolves.toEqual({
      id: 'site_1',
      brandId: 'brand_1',
      organizationId: 'org_1',
    });
    await expect(assertSiteInScope(db, 'site_1', { brandId: 'brand_2' })).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(assertSiteInScope(db, 'site_1', { organizationId: 'org_2' })).rejects.toMatchObject({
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

    await expect(assertArticleInScope(db, 'art_1', { brandId: 'brand_1' })).resolves.toEqual({
      id: 'art_1',
      siteId: 'site_1',
      brandId: 'brand_1',
      organizationId: 'org_1',
    });
    await expect(assertArticleInScope(db, 'art_1', { brandId: 'brand_2' })).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(assertArticleInScope(db, 'art_1', { organizationId: 'org_2' })).rejects.toMatchObject({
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

    await expect(assertKeywordInScope(db, 'kw_1', { brandId: 'brand_1' })).resolves.toEqual({
      id: 'kw_1',
      siteId: 'site_1',
      brandId: 'brand_1',
      organizationId: 'org_1',
    });
    await expect(assertKeywordInScope(db, 'kw_1', { brandId: 'brand_2' })).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(assertKeywordInScope(db, 'kw_1', { organizationId: 'org_2' })).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
