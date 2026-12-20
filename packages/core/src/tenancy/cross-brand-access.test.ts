import { describe, expect, it, vi } from 'vitest';
import type { PrismaClient } from '@prisma/client';
import type { Actor } from '../auth/authorize';
import { CrossTenantAccessError } from './scope';
import { getBrand, setBrandStatus, updateBrand } from '../services/brand-service';
import {
  createSite,
  deleteSite,
  getSite,
  setSiteCredentials,
  updateSite,
} from '../services/site-service';
import {
  approveArticle,
  getArticle,
  listSiteArticles,
  updateArticleDraft,
} from '../services/article-service';
import {
  addKeywords,
  deleteKeyword,
  listKeywords,
  updateKeyword,
} from '../services/keyword-service';
import { getStyleGuide, upsertStyleGuide } from '../services/style-guide-service';
import { listSitePosts, syncSitePosts } from '../services/site-post-service';

const admin: Actor = { id: 'u_admin', role: 'ADMIN', organizationId: 'org_default' };
const scopeBrandA = { organizationId: 'org_default', brandId: 'brand_a' };

function makeCrossBrandDb() {
  const tx = {
    brand: {
      findUnique: vi.fn().mockResolvedValue({ id: 'brand_b', organizationId: 'org_other' }),
    },
    site: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'site_b',
        brandId: 'brand_b',
        brand: { organizationId: 'org_default' },
      }),
    },
    article: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'art_b',
        siteId: 'site_b',
        site: { brandId: 'brand_b', brand: { organizationId: 'org_default' } },
      }),
    },
    keyword: {
      findUnique: vi.fn().mockResolvedValue({
        id: 'kw_b',
        siteId: 'site_b',
        site: { brandId: 'brand_b', brand: { organizationId: 'org_default' } },
      }),
    },
  };

  return {
    brand: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: tx.brand.findUnique,
    },
    site: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: tx.site.findUnique,
    },
    article: {
      findFirst: vi.fn().mockResolvedValue(null),
      findUnique: tx.article.findUnique,
    },
    keyword: {
      findUnique: tx.keyword.findUnique,
    },
    $transaction: vi.fn(async (cb: (t: typeof tx) => Promise<unknown>) => cb(tx)),
  } as unknown as PrismaClient;
}

describe('cross-brand isolation across services', () => {
  it('blocks cross-org and cross-brand access on Brand service with null/404', async () => {
    const db = makeCrossBrandDb();
    await expect(
      getBrand(db, admin, 'brand_b', { organizationId: 'org_default' }),
    ).resolves.toBeNull();
    await expect(
      updateBrand(
        db,
        admin,
        'brand_b',
        { name: 'Hijack', primaryUrl: 'https://evil.example' },
        { organizationId: 'org_default' },
      ),
    ).rejects.toMatchObject({ name: 'CrossTenantAccessError', statusCode: 404 });
    await expect(
      setBrandStatus(db, admin, 'brand_b', 'ARCHIVED', scopeBrandA),
    ).rejects.toBeInstanceOf(CrossTenantAccessError);
  });

  it('blocks cross-brand access on Site service with null/404', async () => {
    const db = makeCrossBrandDb();
    await expect(getSite(db, admin, 'site_b', scopeBrandA)).resolves.toBeNull();
    await expect(
      createSite(
        db,
        admin,
        { brandId: 'brand_b', name: 'Site B', baseUrl: 'https://b.example.com' },
        scopeBrandA,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(
      updateSite(db, admin, 'site_b', { name: 'X', baseUrl: 'https://b.example.com' }, scopeBrandA),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteSite(db, admin, 'site_b', scopeBrandA)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      setSiteCredentials(
        db,
        admin,
        'site_b',
        { cmsType: 'WORDPRESS', username: 'u', applicationPassword: 'p' },
        scopeBrandA,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('blocks cross-brand access on Article service with null/404', async () => {
    const db = makeCrossBrandDb();
    await expect(getArticle(db, admin, 'art_b', scopeBrandA)).resolves.toBeNull();
    await expect(listSiteArticles(db, admin, 'site_b', scopeBrandA)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      updateArticleDraft(
        db,
        admin,
        'art_b',
        { title: 'Edit', contentMarkdown: 'Body' },
        scopeBrandA,
      ),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(approveArticle(db, admin, 'art_b', { scope: scopeBrandA })).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it('blocks cross-brand access on Keyword, StyleGuide, and SitePost services with 404', async () => {
    const db = makeCrossBrandDb();
    await expect(listKeywords(db, admin, 'site_b', scopeBrandA)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      addKeywords(db, admin, { siteId: 'site_b', terms: ['seo'] }, scopeBrandA),
    ).rejects.toMatchObject({ statusCode: 404 });
    await expect(deleteKeyword(db, admin, 'kw_b', scopeBrandA)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      updateKeyword(db, admin, 'kw_b', { priority: 5 }, scopeBrandA),
    ).rejects.toMatchObject({ statusCode: 404 });

    await expect(getStyleGuide(db, admin, 'site_b', scopeBrandA)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(
      upsertStyleGuide(db, admin, 'site_b', { systemPrompt: 'Write well.' }, scopeBrandA),
    ).rejects.toMatchObject({ statusCode: 404 });

    await expect(listSitePosts(db, admin, 'site_b', scopeBrandA)).rejects.toMatchObject({
      statusCode: 404,
    });
    await expect(syncSitePosts(db, admin, 'site_b', { scope: scopeBrandA })).rejects.toMatchObject({
      statusCode: 404,
    });
  });
});
