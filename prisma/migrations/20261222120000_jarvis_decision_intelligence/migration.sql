-- CreateTable
CREATE TABLE "JarvisDecisionEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "ownerId" TEXT NOT NULL,
    "runId" TEXT,
    "purpose" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "latencyMs" INTEGER,
    "confidence" DOUBLE PRECISION,
    "selectedAgent" TEXT,
    "fallbackReason" TEXT,
    "cacheHit" BOOLEAN NOT NULL DEFAULT false,
    "shadowDisagreement" BOOLEAN NOT NULL DEFAULT false,
    "inputTokens" INTEGER,
    "outputTokens" INTEGER,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JarvisDecisionEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "JarvisDecisionEvent_tenant_owner_created_idx" ON "JarvisDecisionEvent"("tenantId", "ownerId", "createdAt");

-- CreateIndex
CREATE INDEX "JarvisDecisionEvent_runId_idx" ON "JarvisDecisionEvent"("runId");