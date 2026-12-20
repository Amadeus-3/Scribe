-- Every user now belongs to exactly one organisation. Existing users (all of
-- them belong to the single self-hosted workspace) move into org_default,
-- which is created here if no earlier code path did.
INSERT INTO "Organization" ("id", "name", "slug", "plan", "createdAt", "updatedAt")
VALUES ('org_default', 'Default Organization', 'default', 'self_hosted', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP)
ON CONFLICT ("id") DO NOTHING;

ALTER TABLE "User" ADD COLUMN "organizationId" TEXT;
UPDATE "User" SET "organizationId" = 'org_default' WHERE "organizationId" IS NULL;
ALTER TABLE "User" ALTER COLUMN "organizationId" SET NOT NULL;

CREATE INDEX "User_organizationId_idx" ON "User"("organizationId");

ALTER TABLE "User" ADD CONSTRAINT "User_organizationId_fkey" FOREIGN KEY ("organizationId") REFERENCES "Organization"("id") ON DELETE CASCADE ON UPDATE CASCADE;
