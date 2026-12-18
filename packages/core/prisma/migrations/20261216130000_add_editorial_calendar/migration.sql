-- AlterEnum
ALTER TYPE "AssetStatus" ADD VALUE 'PLANNED' BEFORE 'QUEUED';

-- AlterTable
ALTER TABLE "Keyword" ADD COLUMN     "scheduledOn" DATE;

-- AlterTable
ALTER TABLE "MediaAsset" ADD COLUMN     "notes" TEXT,
ADD COLUMN     "postedAt" TIMESTAMP(3),
ADD COLUMN     "scheduledOn" DATE;

-- CreateIndex
CREATE INDEX "Keyword_siteId_scheduledOn_idx" ON "Keyword"("siteId", "scheduledOn");

-- CreateIndex
CREATE INDEX "MediaAsset_brandId_scheduledOn_idx" ON "MediaAsset"("brandId", "scheduledOn");
