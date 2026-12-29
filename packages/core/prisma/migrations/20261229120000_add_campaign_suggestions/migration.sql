-- AlterEnum
ALTER TYPE "CampaignSource" ADD VALUE 'SUGGESTION';

-- AlterTable
ALTER TABLE "Keyword" ADD COLUMN     "campaignId" TEXT,
ADD COLUMN     "notes" TEXT;

-- CreateTable
CREATE TABLE "CampaignSuggestion" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "request" TEXT,
    "payload" JSONB NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CampaignSuggestion_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "CampaignSuggestion_brandId_status_idx" ON "CampaignSuggestion"("brandId", "status");

-- CreateIndex
CREATE INDEX "Keyword_campaignId_idx" ON "Keyword"("campaignId");

-- AddForeignKey
ALTER TABLE "Keyword" ADD CONSTRAINT "Keyword_campaignId_fkey" FOREIGN KEY ("campaignId") REFERENCES "Campaign"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CampaignSuggestion" ADD CONSTRAINT "CampaignSuggestion_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

