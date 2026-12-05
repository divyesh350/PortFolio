-- JARVIS v10 Architecture: TurnFailure, BrowserProviderConfig, SiteConnection,
-- SessionVaultEntry, plus extended BrowserSession & JarvisSettings columns.
-- Apply with: pnpm db:migrate / prisma migrate deploy
-- DOWN: drop new tables & added columns safely.

ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "browserProviderStrategy" TEXT NOT NULL DEFAULT 'smart';

ALTER TABLE "BrowserSession" ADD COLUMN IF NOT EXISTS "externalSessionId" TEXT;
ALTER TABLE "BrowserSession" ADD COLUMN IF NOT EXISTS "costMicros" INTEGER;
ALTER TABLE "BrowserSession" ADD COLUMN IF NOT EXISTS "executionMode" TEXT DEFAULT 'cdp';
ALTER TABLE "BrowserSession" ADD COLUMN IF NOT EXISTS "siteConnectionId" TEXT;

CREATE TABLE IF NOT EXISTS "TurnFailure" (
  "id" TEXT NOT NULL,
  "channel" TEXT NOT NULL,
  "userInput" TEXT NOT NULL,
  "assistantReply" TEXT,
  "routeClass" TEXT,
  "agentName" TEXT,
  "provider" TEXT,
  "model" TEXT,
  "errorKind" TEXT NOT NULL,
  "errorMessage" TEXT,
  "rating" INTEGER,
  "correction" TEXT,
  "stateSnapshotJson" JSONB,
  "toolReceiptsJson" JSONB,
  "voiceTranscriptMeta" JSONB,
  "status" TEXT NOT NULL DEFAULT 'open',
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "TurnFailure_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TurnFailure_status_createdAt_idx" ON "TurnFailure"("status", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "TurnFailure_channel_errorKind_createdAt_idx" ON "TurnFailure"("channel", "errorKind", "createdAt" DESC);

CREATE TABLE IF NOT EXISTS "BrowserProviderConfig" (
  "id" TEXT NOT NULL,
  "provider" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "priority" INTEGER NOT NULL DEFAULT 100,
  "monthlyBudgetMicros" INTEGER NOT NULL DEFAULT 5000000,
  "spentMicros" INTEGER NOT NULL DEFAULT 0,
  "monthKey" TEXT,
  "lastLatencyMs" INTEGER,
  "lastFailureAt" TIMESTAMP(3),
  "breakerUntil" TIMESTAMP(3),
  "failureCount" INTEGER NOT NULL DEFAULT 0,
  "metadataJson" JSONB,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "BrowserProviderConfig_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "BrowserProviderConfig_provider_key" UNIQUE ("provider")
);

CREATE TABLE IF NOT EXISTS "SiteConnection" (
  "id" TEXT NOT NULL,
  "site" TEXT NOT NULL,
  "loginState" TEXT NOT NULL DEFAULT 'unconfigured',
  "authMode" TEXT NOT NULL DEFAULT 'none',
  "accountLabel" TEXT,
  "providerName" TEXT,
  "profileName" TEXT,
  "lastVerifiedAt" TIMESTAMP(3),
  "expiresAt" TIMESTAMP(3),
  "lastHealthCheckAt" TIMESTAMP(3),
  "lastError" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SiteConnection_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SiteConnection_site_key" UNIQUE ("site")
);

CREATE TABLE IF NOT EXISTS "SessionVaultEntry" (
  "id" TEXT NOT NULL,
  "site" TEXT NOT NULL,
  "siteConnectionId" TEXT,
  "domainFilter" TEXT NOT NULL,
  "encryptedPayload" TEXT NOT NULL,
  "iv" TEXT NOT NULL,
  "authTag" TEXT NOT NULL,
  "cookieCount" INTEGER NOT NULL DEFAULT 0,
  "payloadBytes" INTEGER NOT NULL DEFAULT 0,
  "expiresAt" TIMESTAMP(3) NOT NULL,
  "revokedAt" TIMESTAMP(3),
  "lastUsedAt" TIMESTAMP(3),
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SessionVaultEntry_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "SessionVaultEntry_site_revokedAt_expiresAt_idx" ON "SessionVaultEntry"("site", "revokedAt", "expiresAt");
