import type { Prisma, PrismaClient, SitePost } from '@prisma/client';
import { authorize, type Actor } from '../auth/authorize';
import { auditActorFields } from '../auth/system-actor';
import { recordAudit } from '../audit/audit-log';
import {
  fetchSitemapPosts,
  fetchStrapiPublishedPosts,
  type SyncFetchLike,
  type SyncedSitePost,
} from '../cms/site-posts-sync';
import { getSiteCredentials } from './site-service';
import { assertSiteInScope, resolveScope, type ScopeNarrowing } from '../tenancy/scope';

export interface SitePostDTO {
  id: string;
  siteId: string;
  url: string;
  slug: string | null;
  title: string;
  source: string;
  externalId: string | null;
  syncedAt: Date;
}

function toSitePostDTO(post: SitePost): SitePostDTO {
  return {
    id: post.id,
    siteId: post.siteId,
    url: post.url,
    slug: post.slug,
    title: post.title,
    source: post.source,
    externalId: post.externalId,
    syncedAt: post.syncedAt,
  };
}

export async function listSitePosts(
  db: PrismaClient,
  actor: Actor,
  siteId: string,
  scope?: ScopeNarrowing,
): Promise<SitePostDTO[]> {
  const s = resolveScope(actor, scope);
  authorize(actor, 'site.read', s);
  await assertSiteInScope(db, siteId, s);
  const rows = await db.sitePost.findMany({
    where: { siteId },
    orderBy: [{ syncedAt: 'desc' }, { title: 'asc' }],
  });
  return rows.map(toSitePostDTO);
}

/**
 * Sync existing published posts for a site from Strapi or its public sitemap
 * into `SitePost`, giving drafters real internal-link targets and cannibalization
 * visibility before Plurafold itself has published articles.
 */
export async function syncSitePosts(
  db: PrismaClient,
  actor: Actor,
  siteId: string,
  options: {
    source?: 'auto' | 'strapi' | 'sitemap';
    fetchFn?: SyncFetchLike;
    resolveHost?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
    now?: Date;
    scope?: ScopeNarrowing;
  } = {},
): Promise<{
  source: 'strapi' | 'sitemap';
  syncedCount: number;
  posts: SitePostDTO[];
}> {
  const s = resolveScope(actor, options.scope);
  authorize(actor, 'site.update', s);
  const scoped = await assertSiteInScope(db, siteId, s);
  authorize(actor, 'site.update', {
    organizationId: scoped.organizationId,
    brandId: scoped.brandId,
  });

  const site = await db.site.findUnique({ where: { id: siteId } });
  if (!site) {
    throw new Error('Site not found.');
  }

  const requested = options.source ?? 'auto';
  const useStrapi =
    requested === 'strapi' ||
    (requested === 'auto' && site.cmsType === 'STRAPI' && Boolean(site.cmsCredentialsEnc));

  let source: 'strapi' | 'sitemap';
  let fetched: SyncedSitePost[];

  if (useStrapi) {
    const credentials = await getSiteCredentials(db, actor, siteId, s);
    if (!credentials || credentials.cmsType !== 'STRAPI') {
      throw new Error('Add Strapi credentials to this site before syncing from Strapi.');
    }
    source = 'strapi';
    fetched = await fetchStrapiPublishedPosts({
      baseUrl: site.baseUrl,
      articlePathPrefix: site.articlePathPrefix,
      credentials,
      fetchFn: options.fetchFn,
    });
  } else {
    source = 'sitemap';
    fetched = await fetchSitemapPosts({
      baseUrl: site.baseUrl,
      articlePathPrefix: site.articlePathPrefix,
      fetchFn: options.fetchFn,
      resolveHost: options.resolveHost,
    });
  }

  const now = options.now ?? new Date();
  const urls = fetched.map((post) => post.url);

  const saved = await db.$transaction(async (tx) => {
    for (const post of fetched) {
      await tx.sitePost.upsert({
        where: { siteId_url: { siteId, url: post.url } },
        create: {
          siteId,
          url: post.url,
          slug: post.slug,
          title: post.title,
          source: post.source,
          externalId: post.externalId,
          syncedAt: now,
        },
        update: {
          slug: post.slug,
          title: post.title,
          source: post.source,
          externalId: post.externalId,
          syncedAt: now,
        },
      });
    }

    await tx.sitePost.deleteMany({
      where: {
        siteId,
        source,
        ...(urls.length > 0 ? { url: { notIn: urls } } : {}),
      },
    });

    await recordAudit(tx, {
      ...auditActorFields(actor),
      action: 'site.posts.synced',
      entityType: 'Site',
      entityId: siteId,
      organizationId: scoped.organizationId,
      brandId: scoped.brandId,
      metadata: { source, count: fetched.length } as Prisma.InputJsonValue,
    });

    return tx.sitePost.findMany({
      where: { siteId },
      orderBy: [{ syncedAt: 'desc' }, { title: 'asc' }],
    });
  });

  return {
    source,
    syncedCount: fetched.length,
    posts: saved.map(toSitePostDTO),
  };
}
