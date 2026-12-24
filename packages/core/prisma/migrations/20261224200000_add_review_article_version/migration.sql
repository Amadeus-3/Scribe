-- A review now records which version of the article was signed, so publishing
-- can refuse anything that changed afterwards.
ALTER TABLE "Review" ADD COLUMN "articleVersion" INTEGER;

-- Until now every new version came with a revision, so an existing review
-- signed the newest revision that was there when it was written.
UPDATE "Review" AS r
SET "articleVersion" = (
  SELECT MAX(v."version")
  FROM "ArticleRevision" AS v
  WHERE v."articleId" = r."articleId" AND v."createdAt" <= r."createdAt"
);
