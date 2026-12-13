-- JARVIS v15 flagship OS (additive)

ALTER TABLE "JarvisSettings"
  ADD COLUMN IF NOT EXISTS "voiceEngineMode" TEXT NOT NULL DEFAULT 'classic',
  ADD COLUMN IF NOT EXISTS "liveVoiceStandbySec" INTEGER NOT NULL DEFAULT 25,
  ADD COLUMN IF NOT EXISTS "runtimePreset" TEXT NOT NULL DEFAULT 'auto',
  ADD COLUMN IF NOT EXISTS "wikiAutoCompileEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "tier1FastReadsEnabled" BOOLEAN NOT NULL DEFAULT true;

ALTER TABLE "JarvisSkill"
  ADD COLUMN IF NOT EXISTS "lifecycleStage" TEXT NOT NULL DEFAULT 'testing',
  ADD COLUMN IF NOT EXISTS "testSuccessCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "testFixCount" INTEGER NOT NULL DEFAULT 0,
  ADD COLUMN IF NOT EXISTS "lastTestedAt" TIMESTAMPTZ,
  ADD COLUMN IF NOT EXISTS "discoveredFrom" TEXT;

CREATE TABLE IF NOT EXISTS "JarvisApiToken" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "tokenPrefix" TEXT NOT NULL,
  "tokenHash" TEXT NOT NULL,
  "scopesJson" JSONB NOT NULL DEFAULT '["chat:rw","skills:run","artifacts:read","voice:live"]'::jsonb,
  "lastUsedAt" TIMESTAMPTZ,
  "expiresAt" TIMESTAMPTZ,
  "revokedAt" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "JarvisApiToken_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "JarvisApiToken_tokenHash_key" ON "JarvisApiToken"("tokenHash");
CREATE INDEX IF NOT EXISTS "JarvisApiToken_tenantId_revokedAt_idx" ON "JarvisApiToken"("tenantId", "revokedAt");

CREATE TABLE IF NOT EXISTS "WikiSourceSync" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "rawVaultPath" TEXT NOT NULL,
  "contentSha256" TEXT NOT NULL,
  "targetWikiPath" TEXT,
  "status" TEXT NOT NULL DEFAULT 'pending',
  "lastError" TEXT,
  "compiledAt" TIMESTAMPTZ,
  "updatedAt" TIMESTAMPTZ NOT NULL,
  CONSTRAINT "WikiSourceSync_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "WikiSourceSync_tenantId_rawVaultPath_key"
  ON "WikiSourceSync"("tenantId", "rawVaultPath");
CREATE INDEX IF NOT EXISTS "WikiSourceSync_tenantId_status_idx" ON "WikiSourceSync"("tenantId", "status");

CREATE TABLE IF NOT EXISTS "LiveVoiceSession" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "ttsEngine" TEXT NOT NULL,
  "activeDurationSec" INTEGER NOT NULL DEFAULT 0,
  "standbyDurationSec" INTEGER NOT NULL DEFAULT 0,
  "inputAudioTokens" INTEGER NOT NULL DEFAULT 0,
  "outputAudioTokens" INTEGER NOT NULL DEFAULT 0,
  "estimatedCostMicros" INTEGER NOT NULL DEFAULT 0,
  "uiCommandsCount" INTEGER NOT NULL DEFAULT 0,
  "toolDelegations" INTEGER NOT NULL DEFAULT 0,
  "startedAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "endedAt" TIMESTAMPTZ,
  CONSTRAINT "LiveVoiceSession_pkey" PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LiveVoiceSession_tenantId_startedAt_idx"
  ON "LiveVoiceSession"("tenantId", "startedAt" DESC);

CREATE TABLE IF NOT EXISTS "OwnerTerminalSession" (
  "id" TEXT NOT NULL,
  "tmuxName" TEXT NOT NULL,
  "preset" TEXT NOT NULL,
  "status" TEXT NOT NULL DEFAULT 'active',
  "lastActivityAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "closedAt" TIMESTAMPTZ,
  CONSTRAINT "OwnerTerminalSession_pkey" PRIMARY KEY ("id")
);
CREATE UNIQUE INDEX IF NOT EXISTS "OwnerTerminalSession_tmuxName_key" ON "OwnerTerminalSession"("tmuxName");