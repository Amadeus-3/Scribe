-- CreateTable
CREATE TABLE "ClientShare" (
    "id" TEXT NOT NULL,
    "brandId" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "tokenHash" TEXT NOT NULL,
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "revokedAt" TIMESTAMP(3),
    "createdById" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientShare_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientShareItem" (
    "id" TEXT NOT NULL,
    "shareId" TEXT NOT NULL,
    "assetId" TEXT,
    "articleId" TEXT,

    CONSTRAINT "ClientShareItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "ClientFeedback" (
    "id" TEXT NOT NULL,
    "itemId" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "decision" "ReviewDecision" NOT NULL,
    "clientName" TEXT NOT NULL,
    "comment" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ClientFeedback_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "ClientShare_tokenHash_key" ON "ClientShare"("tokenHash");

-- CreateIndex
CREATE INDEX "ClientShare_brandId_createdAt_idx" ON "ClientShare"("brandId", "createdAt");

-- CreateIndex
CREATE INDEX "ClientShareItem_assetId_idx" ON "ClientShareItem"("assetId");

-- CreateIndex
CREATE INDEX "ClientShareItem_articleId_idx" ON "ClientShareItem"("articleId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientShareItem_shareId_assetId_key" ON "ClientShareItem"("shareId", "assetId");

-- CreateIndex
CREATE UNIQUE INDEX "ClientShareItem_shareId_articleId_key" ON "ClientShareItem"("shareId", "articleId");

-- CreateIndex
CREATE INDEX "ClientFeedback_itemId_createdAt_idx" ON "ClientFeedback"("itemId", "createdAt");

-- AddForeignKey
ALTER TABLE "ClientShare" ADD CONSTRAINT "ClientShare_brandId_fkey" FOREIGN KEY ("brandId") REFERENCES "Brand"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientShareItem" ADD CONSTRAINT "ClientShareItem_shareId_fkey" FOREIGN KEY ("shareId") REFERENCES "ClientShare"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientShareItem" ADD CONSTRAINT "ClientShareItem_assetId_fkey" FOREIGN KEY ("assetId") REFERENCES "MediaAsset"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientShareItem" ADD CONSTRAINT "ClientShareItem_articleId_fkey" FOREIGN KEY ("articleId") REFERENCES "Article"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ClientFeedback" ADD CONSTRAINT "ClientFeedback_itemId_fkey" FOREIGN KEY ("itemId") REFERENCES "ClientShareItem"("id") ON DELETE CASCADE ON UPDATE CASCADE;

