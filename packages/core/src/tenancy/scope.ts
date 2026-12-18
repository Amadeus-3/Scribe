import type { Prisma } from '@prisma/client';
import type { Db } from '../db/types';

export interface TenantScope {
  organizationId?: string;
  brandId?: string;
}

/**
 * Raised whenever a caller attempts to read or mutate a record outside its
 * active organization/brand scope. Uses 404 semantics so cross-tenant probes
 * cannot distinguish "missing" from "belongs to another tenant".
 */
export class CrossTenantAccessError extends Error {
  readonly statusCode = 404;

  constructor(message: string) {
    super(message);
    this.name = 'CrossTenantAccessError';
  }
}

export function brandWhere(scope?: TenantScope): Prisma.BrandWhereInput {
  const where: Prisma.BrandWhereInput = {};
  if (scope?.organizationId) where.organizationId = scope.organizationId;
  if (scope?.brandId) where.id = scope.brandId;
  return where;
}

export function siteWhere(scope?: TenantScope): Prisma.SiteWhereInput {
  if (!scope?.organizationId && !scope?.brandId) return {};
  const where: Prisma.SiteWhereInput = {};
  if (scope.brandId) where.brandId = scope.brandId;
  if (scope.organizationId) {
    where.brand = { organizationId: scope.organizationId };
  }
  return where;
}

export function articleWhere(scope?: TenantScope): Prisma.ArticleWhereInput {
  const sWhere = siteWhere(scope);
  if (Object.keys(sWhere).length === 0) return {};
  return { site: sWhere };
}

export function keywordWhere(scope?: TenantScope): Prisma.KeywordWhereInput {
  const sWhere = siteWhere(scope);
  if (Object.keys(sWhere).length === 0) return {};
  return { site: sWhere };
}

export function auditLogWhere(scope?: TenantScope): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = {};
  if (scope?.organizationId) where.organizationId = scope.organizationId;
  if (scope?.brandId) where.brandId = scope.brandId;
  return where;
}

export function mediaFileWhere(scope?: TenantScope): Prisma.MediaFileWhereInput {
  const where: Prisma.MediaFileWhereInput = {};
  if (scope?.organizationId) where.organizationId = scope.organizationId;
  if (scope?.brandId) where.brandId = scope.brandId;
  return where;
}

export function mediaAssetWhere(scope?: TenantScope): Prisma.MediaAssetWhereInput {
  if (!scope?.organizationId && !scope?.brandId) return {};
  const where: Prisma.MediaAssetWhereInput = {};
  if (scope.brandId) where.brandId = scope.brandId;
  if (scope.organizationId) {
    where.brand = { organizationId: scope.organizationId };
  }
  return where;
}

export async function assertAssetInScope(
  db: Db,
  assetId: string,
  scope?: TenantScope,
): Promise<{ id: string; brandId: string; organizationId: string }> {
  const asset = await db.mediaAsset.findUnique({
    where: { id: assetId },
    select: { id: true, brandId: true, brand: { select: { organizationId: true } } },
  });
  if (!asset) {
    throw new CrossTenantAccessError('Asset not found.');
  }
  if (scope?.organizationId && asset.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Asset not found.');
  }
  if (scope?.brandId && asset.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Asset not found.');
  }
  return { id: asset.id, brandId: asset.brandId, organizationId: asset.brand.organizationId };
}

export function campaignWhere(scope?: TenantScope): Prisma.CampaignWhereInput {
  if (!scope?.organizationId && !scope?.brandId) return {};
  const where: Prisma.CampaignWhereInput = {};
  if (scope.brandId) where.brandId = scope.brandId;
  if (scope.organizationId) {
    where.brand = { organizationId: scope.organizationId };
  }
  return where;
}

export async function assertCampaignInScope(
  db: Db,
  campaignId: string,
  scope?: TenantScope,
): Promise<{ id: string; brandId: string; organizationId: string }> {
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, brandId: true, brand: { select: { organizationId: true } } },
  });
  if (!campaign) {
    throw new CrossTenantAccessError('Campaign not found.');
  }
  if (scope?.organizationId && campaign.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Campaign not found.');
  }
  if (scope?.brandId && campaign.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Campaign not found.');
  }
  return {
    id: campaign.id,
    brandId: campaign.brandId,
    organizationId: campaign.brand.organizationId,
  };
}

export async function assertMediaFileInScope(
  db: Db,
  mediaFileId: string,
  scope?: TenantScope,
): Promise<{ id: string; organizationId: string; brandId: string | null }> {
  const file = await db.mediaFile.findUnique({
    where: { id: mediaFileId },
    select: { id: true, organizationId: true, brandId: true },
  });
  if (!file) {
    throw new CrossTenantAccessError('Media file not found.');
  }
  if (scope?.organizationId && file.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Media file not found.');
  }
  if (scope?.brandId && file.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Media file not found.');
  }
  return file;
}

export async function assertBrandInScope(
  db: Db,
  brandId: string,
  scope?: TenantScope,
): Promise<{ id: string; organizationId: string }> {
  if (scope?.brandId && scope.brandId !== brandId) {
    throw new CrossTenantAccessError('Brand not found.');
  }
  const brand = await db.brand.findUnique({
    where: { id: brandId },
    select: { id: true, organizationId: true },
  });
  if (!brand) {
    throw new CrossTenantAccessError('Brand not found.');
  }
  if (scope?.organizationId && brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Brand not found.');
  }
  return brand;
}

export async function assertSiteInScope(
  db: Db,
  siteId: string,
  scope?: TenantScope,
): Promise<{ id: string; brandId: string; organizationId: string }> {
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, brandId: true, brand: { select: { organizationId: true } } },
  });
  if (!site) {
    throw new CrossTenantAccessError('Site not found.');
  }
  if (scope?.brandId && site.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Site not found.');
  }
  if (scope?.organizationId && site.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Site not found.');
  }
  return { id: site.id, brandId: site.brandId, organizationId: site.brand.organizationId };
}

export async function assertArticleInScope(
  db: Db,
  articleId: string,
  scope?: TenantScope,
): Promise<{ id: string; siteId: string; brandId: string; organizationId: string }> {
  const article = await db.article.findUnique({
    where: { id: articleId },
    select: {
      id: true,
      siteId: true,
      site: { select: { brandId: true, brand: { select: { organizationId: true } } } },
    },
  });
  if (!article) {
    throw new CrossTenantAccessError('Article not found.');
  }
  if (scope?.brandId && article.site.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Article not found.');
  }
  if (scope?.organizationId && article.site.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Article not found.');
  }
  return {
    id: article.id,
    siteId: article.siteId,
    brandId: article.site.brandId,
    organizationId: article.site.brand.organizationId,
  };
}

export async function assertKeywordInScope(
  db: Db,
  keywordId: string,
  scope?: TenantScope,
): Promise<{ id: string; siteId: string; brandId: string; organizationId: string }> {
  const keyword = await db.keyword.findUnique({
    where: { id: keywordId },
    select: {
      id: true,
      siteId: true,
      site: { select: { brandId: true, brand: { select: { organizationId: true } } } },
    },
  });
  if (!keyword) {
    throw new CrossTenantAccessError('Keyword not found.');
  }
  if (scope?.brandId && keyword.site.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Keyword not found.');
  }
  if (scope?.organizationId && keyword.site.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Keyword not found.');
  }
  return {
    id: keyword.id,
    siteId: keyword.siteId,
    brandId: keyword.site.brandId,
    organizationId: keyword.site.brand.organizationId,
  };
}
