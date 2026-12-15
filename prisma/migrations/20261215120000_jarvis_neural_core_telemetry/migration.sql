-- CreateTable
CREATE TABLE IF NOT EXISTS "JarvisExecutionRun" (
    "id" TEXT NOT NULL,
    "triggerType" TEXT NOT NULL,
    "triggerRefId" TEXT,
    "title" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'running',
    "activeRegion" TEXT,
    "summary" TEXT,
    "latencyMs" INTEGER,
    "startedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "endedAt" TIMESTAMP(3),

    CONSTRAINT "JarvisExecutionRun_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE IF NOT EXISTS "JarvisToolCallEvent" (
    "id" TEXT NOT NULL,
    "runId" TEXT NOT NULL,
    "sequence" INTEGER NOT NULL DEFAULT 0,
    "eventType" TEXT NOT NULL,
    "regionId" TEXT NOT NULL,
    "toolId" TEXT,
    "toolName" TEXT,
    "orbitId" TEXT,
    "status" TEXT NOT NULL DEFAULT 'ok',
    "summary" TEXT NOT NULL,
    "payloadJson" JSONB,
    "latencyMs" INTEGER,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JarvisToolCallEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX IF NOT EXISTS "JarvisExecutionRun_status_startedAt_idx" ON "JarvisExecutionRun"("status", "startedAt" DESC);
CREATE INDEX IF NOT EXISTS "JarvisExecutionRun_triggerType_startedAt_idx" ON "JarvisExecutionRun"("triggerType", "startedAt" DESC);
CREATE INDEX IF NOT EXISTS "JarvisToolCallEvent_runId_sequence_idx" ON "JarvisToolCallEvent"("runId", "sequence");
CREATE INDEX IF NOT EXISTS "JarvisToolCallEvent_toolId_createdAt_idx" ON "JarvisToolCallEvent"("toolId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "JarvisToolCallEvent_createdAt_idx" ON "JarvisToolCallEvent"("createdAt" DESC);

-- AddForeignKey
DO $$ BEGIN
  ALTER TABLE "JarvisToolCallEvent" ADD CONSTRAINT "JarvisToolCallEvent_runId_fkey" FOREIGN KEY ("runId") REFERENCES "JarvisExecutionRun"("id") ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;
