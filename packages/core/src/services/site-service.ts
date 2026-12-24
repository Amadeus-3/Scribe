import type { CmsType, PrismaClient, Site, SiteStatus } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { recordAudit } from '../audit/audit-log';
import { encryptSecret, decryptSecret } from '../crypto/encryption';
import type { Db } from '../db/types';
import { slugifyBrandName } from '../domain/brand';
import { normalizeArticlePathPrefix } from '../domain/internal-links';
import { UserFacingError } from '../domain/user-facing-error';
import {
  CmsCredentialsSchema,
  SiteInputSchema,
  type CmsCredentials,
  type SiteCredentialsSummary,
} from '../domain/site';
import {
  CrossTenantAccessError,
  assertBrandInScope,
  assertSiteInScope,
  resolveScope,
  siteWhere,
  type ScopeNarrowing,
} from '../tenancy/scope';

/**
 * Site management service (Spec §6, §8, Phase 1). Every function authorizes the
 * actor, validates input with Zod, and writes an AuditLog row in the same
 * transaction as the mutation. Credentials are AES-256-GCM encrypted at rest and
 * NEVER returned to the client — the safe `SiteDTO` omits the ciphertext.
 */
export interface SiteDTO {
  id: string;
  brandId: string;
  name: string;
  baseUrl: string;
  /** Public URL path prefix for posts (e.g. "/blog"); null = site root. */
  articlePathPrefix: string | null;
  cmsType: CmsType;
  defaultAuthor: string | null;
  status: SiteStatus;
  /** Google Search Console property id (non-secret) for trending-topic discovery. */
  gscPropertyUrl: string | null;
  /** Whether the weekly discovery cron should run for this site. */
  discoveryEnabled: boolean;
  /** Whether the autopilot may draft for this site. */
  autopilotEnabled: boolean;
  /** Per-site weekly target; null inherits the global setting. */
  autopilotArticlesPerWeek: number | null;
  /** Whether credentials are stored — the ciphertext itself is never exposed. */
  hasCredentials: boolean;
  createdAt: Date;
}

function toSiteDTO(site: Site): SiteDTO {
  return {
    id: site.id,
    brandId: site.brandId,
    name: site.name,
    baseUrl: site.baseUrl,
    articlePathPrefix: site.articlePathPrefix,
    cmsType: site.cmsType,
    defaultAuthor: site.defaultAuthor,
    status: site.status,
    gscPropertyUrl: site.gscPropertyUrl,
    discoveryEnabled: site.discoveryEnabled,
    autopilotEnabled: site.autopilotEnabled,
    autopilotArticlesPerWeek: site.autopilotArticlesPerWeek,
    hasCredentials: Boolean(site.cmsCredentialsEnc),
    createdAt: site.createdAt,
  };
}

function parseCmsCredentials(cmsType: CmsType, raw: unknown): CmsCredentials {
  const base = raw && typeof raw === 'object' ? raw : {};
  const candidate = 'cmsType' in base ? base : { cmsType, ...base };

  return CmsCredentialsSchema.parse(candidate);
}

function toCredentialsSummary(
  cmsType: CmsType,
  credentials: CmsCredentials | null,
): SiteCredentialsSummary {
  if (cmsType === 'STRAPI') {
    const strapi = credentials?.cmsType === 'STRAPI' ? credentials : null;
    return {
      cmsType: 'STRAPI',
      apiBaseUrl: strapi?.apiBaseUrl ?? null,
      collectionApiId: strapi?.collectionApiId ?? 'articles',
      fieldMap: strapi?.fieldMap ?? {
        title: 'title',
        slug: 'slug',
        content: 'content',
        metaDescription: 'description',
        image: 'image',
        readTime: 'readTime',
        author: 'author',
        date: 'date',
        featured: 'featured',
        category: 'category',
        tags: 'tags',
      },
      contentFormat: strapi?.contentFormat ?? 'HTML',
      // A site that was never configured starts safe. Stored credentials always
      // carry their own value, so existing sites keep publishing as they do today.
      publicationStatus: strapi?.publicationStatus ?? 'DRAFT',
      locale: strapi?.locale ?? null,
      hasSecret: credentials?.cmsType === 'STRAPI' && credentials.apiToken.length > 0,
    };
  }

  const wordPress = credentials?.cmsType === 'WORDPRESS' ? credentials : null;
  return {
    cmsType: 'WORDPRESS',
    apiBaseUrl: wordPress?.apiBaseUrl ?? null,
    username: wordPress?.username ?? null,
    publicationStatus: wordPress?.publicationStatus ?? 'DRAFT',
    hasSecret: Boolean(wordPress?.applicationPassword),
  };
}

async function createAutoBrandForSite(
  tx: Db,
  organizationId: string,
  name: string,
  baseUrl: string,
): Promise<{ id: string; organizationId: string }> {
  const baseSlug = slugifyBrandName(name);
  let slug = baseSlug;
  for (let suffix = 2; suffix < 100; suffix += 1) {
    const existing = await tx.brand.findUnique({
      where: { organizationId_slug: { organizationId, slug } },
      select: { id: true },
    });
    if (!existing) break;
    slug = `${baseSlug}-${suffix}`;
  }
  const brand = await tx.brand.create({
    data: {
      organizationId,
      name,
      slug,
      primaryUrl: baseUrl,
    },
    select: { id: true, organizationId: true },
  });
  return brand;
}

export async function listSites(
  db: PrismaClient,
  actor: Actor,
  scope?: ScopeNarrowing,
): Promise<SiteDTO[]> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.read', s);
  const sites = await db.site.findMany({
    where: siteWhere(s),
    orderBy: { createdAt: 'desc' },
  });
  return sites.map(toSiteDTO);
}

export async function getSite(
  db: PrismaClient,
  actor: Actor,
  id: string,
  scope?: ScopeNarrowing,
): Promise<SiteDTO | null> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.read', s);
  const site = await db.site.findFirst({ where: { id, ...siteWhere(s) } });
  return site ? toSiteDTO(site) : null;
}

export async function createSite(
  db: PrismaClient,
  actor: Actor,
  input: unknown,
  scope?: ScopeNarrowing,
): Promise<SiteDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.create', s);
  const data = SiteInputSchema.parse(input);
  if (data.brandId && s.brandId && data.brandId !== s.brandId) {
    throw new CrossTenantAccessError('Brand not found.');
  }
  const requestedBrandId = data.brandId ?? s.brandId;

  return db.$transaction(async (tx) => {
    // A named brand must be one of the actor's; otherwise the auto-created brand
    // goes into the actor's own organisation.
    const brand = requestedBrandId
      ? await assertBrandInScope(tx, requestedBrandId, s)
      : await createAutoBrandForSite(tx, s.organizationId, data.name, data.baseUrl);

    authorize(actor, 'site.create', {
      organizationId: brand.organizationId,
      brandId: brand.id,
    });

    const site = await tx.site.create({
      data: {
        brandId: brand.id,
        name: data.name,
        baseUrl: data.baseUrl,
        articlePathPrefix: normalizeArticlePathPrefix(data.articlePathPrefix) || null,
        cmsType: data.cmsType,
        defaultAuthor: data.defaultAuthor ?? null,
        gscPropertyUrl: data.gscPropertyUrl ?? null,
        discoveryEnabled: data.discoveryEnabled,
        autopilotEnabled: data.autopilotEnabled,
        autopilotArticlesPerWeek: data.autopilotArticlesPerWeek,
      },
    });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'site.created',
      entityType: 'Site',
      entityId: site.id,
      organizationId: brand.organizationId,
      brandId: brand.id,
      metadata: { name: site.name, baseUrl: site.baseUrl },
    });
    return toSiteDTO(site);
  });
}

export async function updateSite(
  db: PrismaClient,
  actor: Actor,
  id: string,
  input: unknown,
  scope?: ScopeNarrowing,
): Promise<SiteDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.update', s);
  return db.$transaction(async (tx) => {
    const scoped = await assertSiteInScope(tx, id, s);
    authorize(actor, 'site.update', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    // Parsed only once the site is known to be ours, so a foreign id gets the
    // same 404 whatever the input looks like.
    const data = SiteInputSchema.parse(input);
    const current = await tx.site.findUniqueOrThrow({ where: { id } });
    const cmsTypeChanged = current.cmsType !== data.cmsType;
    const site = await tx.site.update({
      where: { id },
      data: {
        name: data.name,
        baseUrl: data.baseUrl,
        articlePathPrefix: normalizeArticlePathPrefix(data.articlePathPrefix) || null,
        cmsType: data.cmsType,
        ...(cmsTypeChanged ? { cmsCredentialsEnc: null } : {}),
        defaultAuthor: data.defaultAuthor ?? null,
        gscPropertyUrl: data.gscPropertyUrl ?? null,
        discoveryEnabled: data.discoveryEnabled,
        autopilotEnabled: data.autopilotEnabled,
        autopilotArticlesPerWeek: data.autopilotArticlesPerWeek,
      },
    });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'site.updated',
      entityType: 'Site',
      entityId: site.id,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: { cmsType: site.cmsType, credentialsCleared: cmsTypeChanged },
    });
    return toSiteDTO(site);
  });
}

export async function deleteSite(
  db: PrismaClient,
  actor: Actor,
  id: string,
  scope?: ScopeNarrowing,
): Promise<SiteDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.delete', s);
  return db.$transaction(async (tx) => {
    const scoped = await assertSiteInScope(tx, id, s);
    authorize(actor, 'site.delete', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    const site = await tx.site.delete({ where: { id } });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'site.deleted',
      entityType: 'Site',
      entityId: site.id,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: { name: site.name, baseUrl: site.baseUrl, cmsType: site.cmsType },
    });
    return toSiteDTO(site);
  });
}

export async function setSiteStatus(
  db: PrismaClient,
  actor: Actor,
  id: string,
  status: SiteStatus,
  scope?: ScopeNarrowing,
): Promise<SiteDTO> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.update', s);
  return db.$transaction(async (tx) => {
    const scoped = await assertSiteInScope(tx, id, s);
    authorize(actor, 'site.update', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    const site = await tx.site.update({ where: { id }, data: { status } });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'site.status.changed',
      entityType: 'Site',
      entityId: site.id,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: { status },
    });
    return toSiteDTO(site);
  });
}

/**
 * Store per-site CMS credentials, encrypted. Admin-only (credential management).
 * The plaintext is never logged or persisted; only the ciphertext is written.
 */
export async function setSiteCredentials(
  db: PrismaClient,
  actor: Actor,
  id: string,
  credentials: unknown,
  scope?: ScopeNarrowing,
): Promise<void> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.credentials.manage', s);
  const base = credentials && typeof credentials === 'object' ? credentials : {};
  const parsed = CmsCredentialsSchema.parse(
    'cmsType' in base ? base : { cmsType: 'WORDPRESS', ...base },
  );
  await db.$transaction(async (tx) => {
    const scoped = await assertSiteInScope(tx, id, s);
    authorize(actor, 'site.credentials.manage', {
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
    });
    if (parsed.cmsType === 'WORDPRESS' && !parsed.apiBaseUrl) {
      const { baseUrl } = await tx.site.findUniqueOrThrow({
        where: { id },
        select: { baseUrl: true },
      });
      if (!baseUrl.startsWith('https://')) {
        throw new UserFacingError(
          "This site's own address is not https, so the password could be read on the way. Enter a WordPress address that starts with https://.",
        );
      }
    }
    // Only after the scope check: encrypting needs the server key, and a caller
    // without access must get a 404, not a configuration error.
    const ciphertext = encryptSecret(JSON.stringify(parsed));
    await tx.site.update({
      where: { id },
      data: { cmsType: parsed.cmsType, cmsCredentialsEnc: ciphertext },
    });
    await recordAudit(tx, {
      actorId: actor.id,
      actorType: 'human',
      action: 'site.credentials.updated',
      entityType: 'Site',
      entityId: id,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      // Never record the secret itself.
      metadata:
        parsed.cmsType === 'WORDPRESS'
          ? {
              cmsType: parsed.cmsType,
              apiBaseUrl: parsed.apiBaseUrl,
              username: parsed.username,
              publicationStatus: parsed.publicationStatus,
            }
          : {
              cmsType: parsed.cmsType,
              apiBaseUrl: parsed.apiBaseUrl,
              collectionApiId: parsed.collectionApiId,
              contentFormat: parsed.contentFormat,
              publicationStatus: parsed.publicationStatus,
            },
    });
  });
}

/**
 * Decrypt credentials for server/worker use (e.g. publishing, Phase 4). Admin
 * authorization required; the result must never be sent to the browser.
 */
export async function getSiteCredentials(
  db: PrismaClient,
  actor: Actor,
  id: string,
  scope?: ScopeNarrowing,
): Promise<CmsCredentials | null> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.credentials.manage', s);
  const scoped = await assertSiteInScope(db, id, s);
  authorize(actor, 'site.credentials.manage', {
    organizationId: scoped.organizationId,
    brandId: scoped.brandId,
  });
  const site = await db.site.findUnique({ where: { id } });
  if (!site?.cmsCredentialsEnc) return null;
  return parseCmsCredentials(site.cmsType, JSON.parse(decryptSecret(site.cmsCredentialsEnc)));
}

/**
 * Admin-only, client-safe metadata for credential forms. Secret values are
 * deliberately omitted while non-secret Strapi mapping can be edited.
 */
export async function getSiteCredentialsSummary(
  db: PrismaClient,
  actor: Actor,
  id: string,
  scope?: ScopeNarrowing,
): Promise<SiteCredentialsSummary> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.credentials.manage', s);
  const scoped = await assertSiteInScope(db, id, s);
  authorize(actor, 'site.credentials.manage', {
    organizationId: scoped.organizationId,
    brandId: scoped.brandId,
  });
  const site = await db.site.findUnique({ where: { id } });
  if (!site) {
    throw new CrossTenantAccessError('Site not found.');
  }
  let credentials: CmsCredentials | null = null;
  if (site.cmsCredentialsEnc) {
    try {
      credentials = parseCmsCredentials(
        site.cmsType,
        JSON.parse(decryptSecret(site.cmsCredentialsEnc)),
      );
    } catch {
      credentials = null;
    }
  }
  return toCredentialsSummary(site.cmsType, credentials);
}
