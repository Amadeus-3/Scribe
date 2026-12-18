-- Phase M3/M4a: BrandKit, BrandKitVersion, BrandKitSuggestion

CREATE TABLE "BrandKit" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "version" INTEGER NOT NULL DEFAULT 1,
    "palette" JSONB NOT NULL,
    "typography" JSONB NOT NULL,
    "logos" JSONB NOT NULL,
    "voice" JSONB NOT NULL,
    "context" JSONB NOT NULL,
    "visualStyle" JSONB NOT NULL,
    "handles" JSONB NOT NULL,
    "templateDefaults" JSONB NOT NULL,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "BrandKit_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BrandKit_brandId_key" ON "BrandKit"("brandId");
ALTER TABLE "BrandKit" ADD CONSTRAINT "BrandKit_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "BrandKitVersion" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "snapshot" JSONB NOT NULL,
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrandKitVersion_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "BrandKitVersion_brandId_version_key" ON "BrandKitVersion"("brandId", "version");
ALTER TABLE "BrandKitVersion" ADD CONSTRAINT "BrandKitVersion_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

CREATE TABLE "BrandKitSuggestion" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BrandKitSuggestion_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "BrandKitSuggestion_brandId_status_idx" ON "BrandKitSuggestion"("brandId", "status");
ALTER TABLE "BrandKitSuggestion" ADD CONSTRAINT "BrandKitSuggestion_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;
