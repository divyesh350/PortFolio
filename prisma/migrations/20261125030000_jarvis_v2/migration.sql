-- Migration: 20261125030000_jarvis_v2.sql
-- Description: Add FinanceEntry soft-void columns, ScheduleWindow.voiceBriefing, and JarvisSettings table
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-11-25

-- UP
ALTER TABLE "FinanceEntry"
  ADD COLUMN IF NOT EXISTS "voidedAt" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "voidReason" TEXT;

CREATE INDEX IF NOT EXISTS "FinanceEntry_type_voidedAt_date_idx"
  ON "FinanceEntry"("type", "voidedAt", "date");

ALTER TABLE "ScheduleWindow"
  ADD COLUMN IF NOT EXISTS "voiceBriefing" BOOLEAN NOT NULL DEFAULT false;

CREATE TABLE IF NOT EXISTS "JarvisSettings" (
  "id" TEXT NOT NULL DEFAULT 'default',
  "activeVoiceProvider" TEXT NOT NULL DEFAULT 'edge',
  "elevenLabsVoiceId" TEXT,
  "voiceCallAutoSend" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "JarvisSettings_pkey" PRIMARY KEY ("id")
);

-- DOWN
-- DROP TABLE IF EXISTS "JarvisSettings";
-- ALTER TABLE "ScheduleWindow" DROP COLUMN IF EXISTS "voiceBriefing";
-- DROP INDEX IF EXISTS "FinanceEntry_type_voidedAt_date_idx";
-- ALTER TABLE "FinanceEntry" DROP COLUMN IF EXISTS "voidReason";
-- ALTER TABLE "FinanceEntry" DROP COLUMN IF EXISTS "voidedAt";
