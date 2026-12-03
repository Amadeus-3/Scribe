-- CreateTable
CREATE TABLE "SitePost" (
    "id" TEXT NOT NULL,
    "siteId" TEXT NOT NULL,
    "url" TEXT NOT NULL,
    "slug" TEXT,
    "title" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "externalId" TEXT,
    "syncedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "SitePost_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SitePost_siteId_idx" ON "SitePost"("siteId");

-- CreateIndex
CREATE UNIQUE INDEX "SitePost_siteId_url_key" ON "SitePost"("siteId", "url");

-- AddForeignKey
ALTER TABLE "SitePost" ADD CONSTRAINT "SitePost_siteId_fkey" FOREIGN KEY ("siteId") REFERENCES "Site"("id") ON DELETE CASCADE ON UPDATE CASCADE;
