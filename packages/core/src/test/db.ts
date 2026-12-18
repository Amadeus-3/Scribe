import { PrismaClient, type Brand } from '@prisma/client';

/**
 * Integration tests run against a dedicated `<db>_test` database derived from
 * DATABASE_URL, so they never touch dev data. The test DB is created + migrated
 * by the vitest globalSetup (test/global-setup.ts).
 */
export function deriveTestUrl(base: string): string {
  const url = new URL(base);
  const dbName = url.pathname.replace(/^\//, '') || 'scribe';
  url.pathname = `/${dbName}_test`;
  return url.toString();
}

/** URL to the server's default `postgres` database (used to CREATE the test DB). */
export function adminUrl(base: string): string {
  const url = new URL(base);
  url.pathname = '/postgres';
  return url.toString();
}

export function testDatabaseUrl(): string {
  if (process.env.TEST_DATABASE_URL) return process.env.TEST_DATABASE_URL;
  const base = process.env.DATABASE_URL;
  if (!base) throw new Error('DATABASE_URL is required for integration tests');
  return deriveTestUrl(base);
}

let client: PrismaClient | undefined;
export function getTestPrisma(): PrismaClient {
  if (!client) {
    client = new PrismaClient({ datasources: { db: { url: testDatabaseUrl() } } });
  }
  return client;
}

// Child-first order is irrelevant with CASCADE, but listing every table keeps
// truncation total and explicit.
const TABLES = [
  'AuditLog',
  'ClientFeedback',
  'ClientShareItem',
  'ClientShare',
  'AssetReview',
  'AssetOutput',
  'AssetRevision',
  'MediaAsset',
  'Campaign',
  'Review',
  'PublishRecord',
  'UsageRecord',
  'ArticleRevision',
  'ArticleImage',
  'Article',
  'Brief',
  'Keyword',
  'StyleGuide',
  'OAuthAuthCode',
  'OAuthClient',
  'McpToken',
  'AuthToken',
  'SitePost',
  'Site',
  'MediaFile',
  'BrandKitSuggestion',
  'BrandKitVersion',
  'BrandKit',
  'Brand',
  'Organization',
  'Setting',
  'ProviderCredential',
  'User',
];

export async function truncateAll(db: PrismaClient): Promise<void> {
  const list = TABLES.map((t) => `"${t}"`).join(', ');
  await db.$executeRawUnsafe(`TRUNCATE TABLE ${list} RESTART IDENTITY CASCADE`);
}

export async function createTestBrand(
  db: PrismaClient,
  overrides: {
    id?: string;
    name?: string;
    slug?: string;
    primaryUrl?: string;
    organizationId?: string;
  } = {},
): Promise<Brand> {
  const organizationId = overrides.organizationId ?? 'org_default';
  await db.organization.upsert({
    where: { id: organizationId },
    create: {
      id: organizationId,
      name: 'Default Organization',
      slug: organizationId === 'org_default' ? 'default' : organizationId,
    },
    update: {},
  });
  const suffix = Math.random().toString(36).slice(2, 8);
  return db.brand.create({
    data: {
      ...(overrides.id ? { id: overrides.id } : {}),
      organizationId,
      name: overrides.name ?? 'Test Brand',
      slug: overrides.slug ?? `test-brand-${suffix}`,
      primaryUrl: overrides.primaryUrl ?? 'https://blog.example.com',
    },
  });
}
