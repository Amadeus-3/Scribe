import { PrismaClient, type Brand, type Prisma, type Role, type User } from '@prisma/client';
import type { Actor } from '../auth/authorize';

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
  'CampaignSuggestion',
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

/** Creates the organisation if it is missing (default: the self-hosted `org_default`). */
export async function ensureTestOrganization(
  db: PrismaClient,
  organizationId = 'org_default',
): Promise<string> {
  await db.organization.upsert({
    where: { id: organizationId },
    create: {
      id: organizationId,
      name: organizationId === 'org_default' ? 'Default Organization' : organizationId,
      slug: organizationId === 'org_default' ? 'default' : organizationId,
    },
    update: {},
  });
  return organizationId;
}

/**
 * A user inside an organisation, and the Actor that represents them. Every user
 * belongs to exactly one organisation, so tests create users through this.
 */
export async function createTestUser(
  db: PrismaClient,
  input: { email: string; role?: Role; organizationId?: string } & Omit<
    Prisma.UserUncheckedCreateInput,
    'email' | 'role' | 'organizationId'
  >,
): Promise<{ user: User; actor: Actor }> {
  const { organizationId: orgInput, role = 'VIEWER', ...rest } = input;
  const organizationId = await ensureTestOrganization(db, orgInput);
  const user = await db.user.create({ data: { ...rest, role, organizationId } });
  return { user, actor: { id: user.id, role: user.role, organizationId } };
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
  const organizationId = await ensureTestOrganization(db, overrides.organizationId);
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
