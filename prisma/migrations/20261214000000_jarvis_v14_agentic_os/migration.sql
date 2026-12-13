-- JARVIS v14 dual-plane owner ops + artifact metering (additive after v13)

ALTER TABLE "JarvisArtifact"
  ADD COLUMN IF NOT EXISTS "sizeBytes" INTEGER NOT NULL DEFAULT 0;

CREATE TABLE IF NOT EXISTS "OwnerDashboardConfig" (
  "id" TEXT PRIMARY KEY DEFAULT 'singleton',
  "ownerHqLayoutJson" JSONB,
  "pinnedOpsAppsJson" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "OwnerOpsSkill" (
  "id" TEXT PRIMARY KEY,
  "slug" TEXT NOT NULL UNIQUE,
  "name" TEXT NOT NULL,
  "description" TEXT NOT NULL,
  "vaultPath" TEXT NOT NULL,
  "defaultModel" TEXT NOT NULL DEFAULT 'auto',
  "defaultEffort" TEXT NOT NULL DEFAULT 'medium',
  "outputKind" TEXT NOT NULL DEFAULT 'markdown',
  "isPinnedToDeck" BOOLEAN NOT NULL DEFAULT true,
  "lastRunAt" TIMESTAMPTZ,
  "lastRunStatus" TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS "OwnerOpsArtifact" (
  "id" TEXT PRIMARY KEY,
  "title" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "sourceSlug" TEXT,
  "summary" TEXT,
  "contentText" TEXT,
  "b2ObjectKey" TEXT,
  "isPinnedApp" BOOLEAN NOT NULL DEFAULT false,
  "isArchived" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "OwnerOpsArtifact_isArchived_createdAt_idx"
  ON "OwnerOpsArtifact" ("isArchived", "createdAt" DESC);