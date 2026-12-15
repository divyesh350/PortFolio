-- AlterTable
ALTER TABLE "WorkspaceProject" ADD COLUMN IF NOT EXISTS "obsidianPath" TEXT;

-- AlterTable
ALTER TABLE "JarvisSettings"
  ADD COLUMN IF NOT EXISTS "llmRotationPolicy" TEXT NOT NULL DEFAULT 'free_first_best',
  ADD COLUMN IF NOT EXISTS "agentModelOverrides" JSONB,
  ADD COLUMN IF NOT EXISTS "gmailMonitorEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS "gmailPollMinutes" INTEGER NOT NULL DEFAULT 15,
  ADD COLUMN IF NOT EXISTS "requireApprovalForCrud" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN IF NOT EXISTS "defaultBrowserProvider" TEXT NOT NULL DEFAULT 'ask';

-- CreateTable
CREATE TABLE IF NOT EXISTS "ProviderSecret" (
    "id" TEXT NOT NULL,
    "keyName" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "label" TEXT NOT NULL,
    "encryptedValue" TEXT NOT NULL,
    "iv" TEXT NOT NULL,
    "authTag" TEXT NOT NULL,
    "lastFour" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "lastTestedAt" TIMESTAMP(3),
    "lastTestStatus" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderSecret_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "GoogleOAuthCredential" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "scopes" TEXT[] DEFAULT ARRAY[]::TEXT[],
    "encryptedAccessToken" TEXT NOT NULL,
    "accessIv" TEXT NOT NULL,
    "accessTag" TEXT NOT NULL,
    "encryptedRefreshToken" TEXT,
    "refreshIv" TEXT,
    "refreshTag" TEXT,
    "expiresAt" TIMESTAMP(3),
    "gmailHistoryId" TEXT,
    "lastGmailSyncAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GoogleOAuthCredential_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "GmailTriageItem" (
    "id" TEXT NOT NULL,
    "gmailMessageId" TEXT NOT NULL,
    "threadId" TEXT,
    "sender" TEXT NOT NULL,
    "subject" TEXT NOT NULL,
    "snippet" TEXT,
    "receivedAt" TIMESTAMP(3) NOT NULL,
    "urgency" TEXT NOT NULL DEFAULT 'fyi',
    "requiresAttention" BOOLEAN NOT NULL DEFAULT false,
    "aiSummary" TEXT,
    "suggestedAction" TEXT,
    "proposalId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'unread',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "GmailTriageItem_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "CandidateApplyProfile" (
    "id" TEXT NOT NULL DEFAULT 'singleton',
    "fullName" TEXT NOT NULL DEFAULT '',
    "email" TEXT NOT NULL DEFAULT '',
    "phone" TEXT NOT NULL DEFAULT '',
    "location" TEXT NOT NULL DEFAULT '',
    "linkedinUrl" TEXT,
    "githubUrl" TEXT,
    "portfolioUrl" TEXT,
    "yearsExperience" INTEGER,
    "currentTitle" TEXT,
    "noticePeriod" TEXT,
    "expectedSalary" TEXT,
    "workAuthorization" TEXT,
    "customAnswersJson" JSONB,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CandidateApplyProfile_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX IF NOT EXISTS "ProviderSecret_keyName_key" ON "ProviderSecret"("keyName");
CREATE INDEX IF NOT EXISTS "ProviderSecret_category_idx" ON "ProviderSecret"("category");
CREATE UNIQUE INDEX IF NOT EXISTS "GoogleOAuthCredential_email_key" ON "GoogleOAuthCredential"("email");
CREATE UNIQUE INDEX IF NOT EXISTS "GmailTriageItem_gmailMessageId_key" ON "GmailTriageItem"("gmailMessageId");
CREATE INDEX IF NOT EXISTS "GmailTriageItem_requiresAttention_status_receivedAt_idx" ON "GmailTriageItem"("requiresAttention", "status", "receivedAt" DESC);
