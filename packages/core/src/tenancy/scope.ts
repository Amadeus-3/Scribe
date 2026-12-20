import type { Prisma } from '@prisma/client';
import type { Actor } from '../auth/authorize';
import type { Db } from '../db/types';

/**
 * The tenant a query runs in. `organizationId` is always present: every helper
 * below filters by it, so a query built from a TenantScope can never reach
 * another organisation's rows. `brandId` optionally narrows to one brand.
 */
export interface TenantScope {
  organizationId: string;
  brandId?: string;
}

/**
 * What a caller may pass to a service to narrow its results (the dashboard's
 * brand switcher). It never widens them: the organisation always comes from the
 * actor, see `resolveScope`.
 */
export type ScopeNarrowing = Partial<TenantScope>;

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

/** The scope of everything an actor may touch, optionally narrowed to one brand. */
export function scopeFor(actor: Actor, brandId?: string | null): TenantScope {
  return brandId
    ? { organizationId: actor.organizationId, brandId }
    : { organizationId: actor.organizationId };
}

/**
 * The scope a service runs in: always the actor's own organisation, narrowed to
 * a brand when the caller asks. A narrowing that names a different organisation
 * is a cross-tenant probe and gets the same 404 as a missing record.
 */
export function resolveScope(actor: Actor, narrow?: ScopeNarrowing | null): TenantScope {
  if (narrow?.organizationId && narrow.organizationId !== actor.organizationId) {
    throw new CrossTenantAccessError('Not found.');
  }
  return scopeFor(actor, narrow?.brandId);
}

export function brandWhere(scope: TenantScope): Prisma.BrandWhereInput {
  const where: Prisma.BrandWhereInput = { organizationId: scope.organizationId };
  if (scope.brandId) where.id = scope.brandId;
  return where;
}

export function siteWhere(scope: TenantScope): Prisma.SiteWhereInput {
  const where: Prisma.SiteWhereInput = { brand: { organizationId: scope.organizationId } };
  if (scope.brandId) where.brandId = scope.brandId;
  return where;
}

export function articleWhere(scope: TenantScope): Prisma.ArticleWhereInput {
  return { site: siteWhere(scope) };
}

export function keywordWhere(scope: TenantScope): Prisma.KeywordWhereInput {
  return { site: siteWhere(scope) };
}

export function auditLogWhere(scope: TenantScope): Prisma.AuditLogWhereInput {
  const where: Prisma.AuditLogWhereInput = { organizationId: scope.organizationId };
  if (scope.brandId) where.brandId = scope.brandId;
  return where;
}

export function mediaFileWhere(scope: TenantScope): Prisma.MediaFileWhereInput {
  const where: Prisma.MediaFileWhereInput = { organizationId: scope.organizationId };
  if (scope.brandId) where.brandId = scope.brandId;
  return where;
}

export function mediaAssetWhere(scope: TenantScope): Prisma.MediaAssetWhereInput {
  const where: Prisma.MediaAssetWhereInput = { brand: { organizationId: scope.organizationId } };
  if (scope.brandId) where.brandId = scope.brandId;
  return where;
}

export async function assertAssetInScope(
  db: Db,
  assetId: string,
  scope: TenantScope,
): Promise<{ id: string; brandId: string; organizationId: string }> {
  const asset = await db.mediaAsset.findUnique({
    where: { id: assetId },
    select: { id: true, brandId: true, brand: { select: { organizationId: true } } },
  });
  if (!asset) {
    throw new CrossTenantAccessError('Asset not found.');
  }
  if (asset.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Asset not found.');
  }
  if (scope.brandId && asset.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Asset not found.');
  }
  return { id: asset.id, brandId: asset.brandId, organizationId: asset.brand.organizationId };
}

export function campaignWhere(scope: TenantScope): Prisma.CampaignWhereInput {
  const where: Prisma.CampaignWhereInput = { brand: { organizationId: scope.organizationId } };
  if (scope.brandId) where.brandId = scope.brandId;
  return where;
}

export async function assertCampaignInScope(
  db: Db,
  campaignId: string,
  scope: TenantScope,
): Promise<{ id: string; brandId: string; organizationId: string }> {
  const campaign = await db.campaign.findUnique({
    where: { id: campaignId },
    select: { id: true, brandId: true, brand: { select: { organizationId: true } } },
  });
  if (!campaign) {
    throw new CrossTenantAccessError('Campaign not found.');
  }
  if (campaign.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Campaign not found.');
  }
  if (scope.brandId && campaign.brandId !== scope.brandId) {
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
  scope: TenantScope,
): Promise<{ id: string; organizationId: string; brandId: string | null }> {
  const file = await db.mediaFile.findUnique({
    where: { id: mediaFileId },
    select: { id: true, organizationId: true, brandId: true },
  });
  if (!file) {
    throw new CrossTenantAccessError('Media file not found.');
  }
  if (file.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Media file not found.');
  }
  if (scope.brandId && file.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Media file not found.');
  }
  return file;
}

export async function assertBrandInScope(
  db: Db,
  brandId: string,
  scope: TenantScope,
): Promise<{ id: string; organizationId: string }> {
  if (scope.brandId && scope.brandId !== brandId) {
    throw new CrossTenantAccessError('Brand not found.');
  }
  const brand = await db.brand.findUnique({
    where: { id: brandId },
    select: { id: true, organizationId: true },
  });
  if (!brand) {
    throw new CrossTenantAccessError('Brand not found.');
  }
  if (brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Brand not found.');
  }
  return brand;
}

export async function assertSiteInScope(
  db: Db,
  siteId: string,
  scope: TenantScope,
): Promise<{ id: string; brandId: string; organizationId: string }> {
  const site = await db.site.findUnique({
    where: { id: siteId },
    select: { id: true, brandId: true, brand: { select: { organizationId: true } } },
  });
  if (!site) {
    throw new CrossTenantAccessError('Site not found.');
  }
  if (scope.brandId && site.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Site not found.');
  }
  if (site.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Site not found.');
  }
  return { id: site.id, brandId: site.brandId, organizationId: site.brand.organizationId };
}

export async function assertArticleInScope(
  db: Db,
  articleId: string,
  scope: TenantScope,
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
  if (scope.brandId && article.site.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Article not found.');
  }
  if (article.site.brand.organizationId !== scope.organizationId) {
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
  scope: TenantScope,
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
  if (scope.brandId && keyword.site.brandId !== scope.brandId) {
    throw new CrossTenantAccessError('Keyword not found.');
  }
  if (keyword.site.brand.organizationId !== scope.organizationId) {
    throw new CrossTenantAccessError('Keyword not found.');
  }
  return {
    id: keyword.id,
    siteId: keyword.siteId,
    brandId: keyword.site.brandId,
    organizationId: keyword.site.brand.organizationId,
  };
}
