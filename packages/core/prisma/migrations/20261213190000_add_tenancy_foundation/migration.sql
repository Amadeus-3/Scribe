-- Phase M1: Tenancy foundation (Organization, Brand, scoped Site/Setting/ProviderCredential/UsageRecord/AuditLog)
-- Expand -> Backfill -> Contract in a single transactional migration.

-- CreateEnum
CREATE TYPE "BrandStatus" AS ENUM ('ACTIVE', 'PAUSED', 'ARCHIVED');

-- CreateTable
CREATE TABLE "Organization" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "plan" TEXT NOT NULL DEFAULT 'self_hosted',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Organization_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Organization_slug_key" ON "Organization"("slug");

-- CreateTable
CREATE TABLE "Brand" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "slug" TEXT NOT NULL,
    "primaryUrl" TEXT NOT NULL,
    "status" "BrandStatus" NOT NULL DEFAULT 'ACTIVE',
    "languages" TEXT[] DEFAULT ARRAY['en']::TEXT[],
    "timezone" TEXT NOT NULL DEFAULT 'UTC',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Brand_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "Brand_organizationId_slug_key" ON "Brand"("organizationId", "slug");
CREATE INDEX "Brand_organizationId_status_idx" ON "Brand"("organizationId", "status");
ALTER TABLE "Brand" ADD CONSTRAINT "Brand_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Seed default self-hosted organization idempotently
INSERT INTO "Organization" ("id", "name", "slug", "plan", "createdAt", "updatedAt")
VALUES ('org_default', 'Default Organization', 'default', 'self_hosted', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

-- Expand Site + backfill one Brand per existing Site + Contract NOT NULL
ALTER TABLE "Site" ADD COLUMN "brandId" TEXT;

INSERT INTO "Brand" ("id", "organizationId", "name", "slug", "primaryUrl", "status", "languages", "timezone", "createdAt", "updatedAt")
SELECT
    'brand_' || s."id",
    'org_default',
    s."name",
    COALESCE(NULLIF(trim(both '-' from lower(regexp_replace(s."name", '[^a-zA-Z0-9]+', '-', 'g'))), ''), 'brand') || '-' || substring(s."id" from 1 for 6),
    s."baseUrl",
    'ACTIVE',
    ARRAY['en']::TEXT[],
    'UTC',
    s."createdAt",
    CURRENT_TIMESTAMP
FROM "Site" s
ON CONFLICT ("id") DO NOTHING;

UPDATE "Site" SET "brandId" = 'brand_' || "id" WHERE "brandId" IS NULL;

ALTER TABLE "Site" ALTER COLUMN "brandId" SET NOT NULL;
CREATE INDEX "Site_brandId_idx" ON "Site"("brandId");
ALTER TABLE "Site" ADD CONSTRAINT "Site_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Expand + Backfill + Contract Setting (non-null organizationId + composite unique key)
ALTER TABLE "Setting" ADD COLUMN "id" TEXT;
ALTER TABLE "Setting" ADD COLUMN "organizationId" TEXT;

UPDATE "Setting"
SET "id" = 'set_' || "key",
    "organizationId" = 'org_default'
WHERE "id" IS NULL OR "organizationId" IS NULL;

ALTER TABLE "Setting" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "Setting" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "Setting" DROP CONSTRAINT "Setting_pkey";
ALTER TABLE "Setting" ADD CONSTRAINT "Setting_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "Setting_organizationId_key_key" ON "Setting"("organizationId", "key");
CREATE INDEX "Setting_organizationId_idx" ON "Setting"("organizationId");
ALTER TABLE "Setting" ADD CONSTRAINT "Setting_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Expand + Backfill + Contract ProviderCredential (non-null organizationId + composite unique key)
ALTER TABLE "ProviderCredential" ADD COLUMN "id" TEXT;
ALTER TABLE "ProviderCredential" ADD COLUMN "organizationId" TEXT;

UPDATE "ProviderCredential"
SET "id" = 'cred_' || "provider",
    "organizationId" = 'org_default'
WHERE "id" IS NULL OR "organizationId" IS NULL;

ALTER TABLE "ProviderCredential" ALTER COLUMN "id" SET NOT NULL;
ALTER TABLE "ProviderCredential" ALTER COLUMN "organizationId" SET NOT NULL;
ALTER TABLE "ProviderCredential" DROP CONSTRAINT "ProviderCredential_pkey";
ALTER TABLE "ProviderCredential" ADD CONSTRAINT "ProviderCredential_pkey" PRIMARY KEY ("id");
CREATE UNIQUE INDEX "ProviderCredential_organizationId_provider_key" ON "ProviderCredential"("organizationId", "provider");
CREATE INDEX "ProviderCredential_organizationId_idx" ON "ProviderCredential"("organizationId");
ALTER TABLE "ProviderCredential" ADD CONSTRAINT "ProviderCredential_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Expand + Backfill UsageRecord
ALTER TABLE "UsageRecord" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "UsageRecord" ADD COLUMN "brandId" TEXT;
ALTER TABLE "UsageRecord" ADD COLUMN "unit" TEXT NOT NULL DEFAULT 'tokens';
ALTER TABLE "UsageRecord" ADD COLUMN "quantity" DECIMAL(14, 4);
ALTER TABLE "UsageRecord" ALTER COLUMN "inputTokens" SET DEFAULT 0;
ALTER TABLE "UsageRecord" ALTER COLUMN "outputTokens" SET DEFAULT 0;

UPDATE "UsageRecord" u
SET "organizationId" = 'org_default',
    "brandId" = s."brandId"
FROM "Article" a
JOIN "Site" s ON s."id" = a."siteId"
WHERE u."articleId" = a."id";

UPDATE "UsageRecord"
SET "organizationId" = 'org_default'
WHERE "organizationId" IS NULL;

CREATE INDEX "UsageRecord_organizationId_createdAt_idx" ON "UsageRecord"("organizationId", "createdAt");
CREATE INDEX "UsageRecord_brandId_createdAt_idx" ON "UsageRecord"("brandId", "createdAt");
ALTER TABLE "UsageRecord" ADD CONSTRAINT "UsageRecord_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "UsageRecord" ADD CONSTRAINT "UsageRecord_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Expand + Backfill AuditLog
ALTER TABLE "AuditLog" ADD COLUMN "organizationId" TEXT;
ALTER TABLE "AuditLog" ADD COLUMN "brandId" TEXT;

UPDATE "AuditLog"
SET "organizationId" = 'org_default'
WHERE "organizationId" IS NULL;

CREATE INDEX "AuditLog_organizationId_createdAt_idx" ON "AuditLog"("organizationId", "createdAt");
CREATE INDEX "AuditLog_brandId_createdAt_idx" ON "AuditLog"("brandId", "createdAt");
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE SET NULL ON UPDATE CASCADE;
ALTER TABLE "AuditLog" ADD CONSTRAINT "AuditLog_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE SET NULL ON UPDATE CASCADE;
