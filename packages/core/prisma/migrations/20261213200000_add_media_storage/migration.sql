-- Phase M2: Media storage (MediaFile, Article.heroMediaFileId, ArticleImage.mediaFileId)

CREATE TYPE "MediaSource" AS ENUM ('UPLOAD', 'GENERATED', 'RENDERED', 'EXTRACTED', 'LIBRARY');

CREATE TABLE "MediaFile" (
    "id" TEXT NOT NULL,
    "organizationId" TEXT NOT NULL,
    "brandId" TEXT,
    "storageKey" TEXT NOT NULL,
    "mimeType" TEXT NOT NULL,
    "bytes" INTEGER NOT NULL,
    "sha256" TEXT NOT NULL,
    "width" INTEGER,
    "height" INTEGER,
    "durationMs" INTEGER,
    "source" "MediaSource" NOT NULL,
    "provenance" JSONB NOT NULL,
    "tags" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "description" TEXT,
    "focalPoint" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "MediaFile_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "MediaFile_storageKey_key" ON "MediaFile"("storageKey");
CREATE INDEX "MediaFile_brandId_source_idx" ON "MediaFile"("brandId", "source");
CREATE INDEX "MediaFile_sha256_idx" ON "MediaFile"("sha256");

ALTER TABLE "MediaFile" ADD CONSTRAINT "MediaFile_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "MediaFile" ADD CONSTRAINT "MediaFile_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

ALTER TABLE "Article" ADD COLUMN "heroMediaFileId" TEXT;
ALTER TABLE "Article" ADD CONSTRAINT "Article_heroMediaFileId_fkey" FOREIGN KEY ("heroMediaFileId") REFERENCES "MediaFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;

ALTER TABLE "ArticleImage" ADD COLUMN "mediaFileId" TEXT;
ALTER TABLE "ArticleImage" ADD CONSTRAINT "ArticleImage_mediaFileId_fkey" FOREIGN KEY ("mediaFileId") REFERENCES "MediaFile"("id") ON DELETE SET NULL ON UPDATE CASCADE;
