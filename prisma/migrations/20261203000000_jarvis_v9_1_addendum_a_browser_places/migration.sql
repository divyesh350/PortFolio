-- JARVIS v9.1 Addendum A: browser sessions, per-site apply policy, Places auth mode.
-- Apply with: pnpm db:migrate / prisma migrate deploy
-- DOWN: drop tables "BrowserSession" and "BrowserSiteConfig"; drop the new JarvisSettings columns.

ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "browserlessRegion" TEXT DEFAULT 'lon';
ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "browserSessionMinutes" INTEGER DEFAULT 10;
ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "browserMonthlyUnitCap" INTEGER DEFAULT 15000;
ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "browserKillSwitch" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "placesAuthMode" TEXT DEFAULT 'api_key';
ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "googleCloudProjectId" TEXT;

CREATE TABLE IF NOT EXISTS "BrowserSiteConfig" (
  "site" TEXT NOT NULL,
  "mode" TEXT NOT NULL DEFAULT 'off',
  "dailyCap" INTEGER NOT NULL DEFAULT 5,
  "provider" TEXT NOT NULL DEFAULT 'browserless',
  "profileName" TEXT,
  "riskAckAt" TIMESTAMP(3),
  "autoPausedAt" TIMESTAMP(3),
  "autoPauseReason" TEXT,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BrowserSiteConfig_pkey" PRIMARY KEY ("site")
);

CREATE TABLE IF NOT EXISTS "BrowserSession" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "site" TEXT NOT NULL,
  "sourceUrl" TEXT,
  "mode" TEXT,
  "jobApplicationId" TEXT,
  "status" TEXT NOT NULL,
  "stage" TEXT,
  "profileName" TEXT,
  "planProposalId" TEXT,
  "submitProposalId" TEXT,
  "lastScreenshotKey" TEXT,
  "proofKey" TEXT,
  "errorKind" TEXT,
  "unitsEstimate" INTEGER,
  "stepLogJson" JSONB,
  "fieldSummaryJson" JSONB,
  "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" TIMESTAMP(3),
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BrowserSession_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "BrowserSession_status_startedAt_idx" ON "BrowserSession"("status", "startedAt");
CREATE INDEX IF NOT EXISTS "BrowserSession_site_startedAt_idx" ON "BrowserSession"("site", "startedAt");

DO $$ BEGIN
  ALTER TABLE "BrowserSession"
    ADD CONSTRAINT "BrowserSession_jobApplicationId_fkey"
    FOREIGN KEY ("jobApplicationId") REFERENCES "JobApplication"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
