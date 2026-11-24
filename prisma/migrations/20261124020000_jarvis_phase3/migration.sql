-- Migration: 20261124020000_jarvis_phase3.sql
-- Description: Add Phase 3 columns to Reminder (message, recurrence) and BriefingDispatch model
-- Reversible: YES

-- UP

-- AlterTable: Reminder
ALTER TABLE "Reminder" ADD COLUMN IF NOT EXISTS "message" TEXT;
ALTER TABLE "Reminder" ADD COLUMN IF NOT EXISTS "recurrence" TEXT NOT NULL DEFAULT 'once';

-- CreateTable: BriefingDispatch
CREATE TABLE IF NOT EXISTS "BriefingDispatch" (
    "id" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "dispatchDate" DATE NOT NULL,
    "sentAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "payload" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "BriefingDispatch_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: BriefingDispatch
CREATE UNIQUE INDEX IF NOT EXISTS "BriefingDispatch_kind_dispatchDate_key" ON "BriefingDispatch"("kind", "dispatchDate");
CREATE INDEX IF NOT EXISTS "BriefingDispatch_dispatchDate_idx" ON "BriefingDispatch"("dispatchDate");

-- DOWN
-- DROP TABLE IF EXISTS "BriefingDispatch";
-- ALTER TABLE "Reminder" DROP COLUMN IF EXISTS "recurrence";
-- ALTER TABLE "Reminder" DROP COLUMN IF EXISTS "message";
