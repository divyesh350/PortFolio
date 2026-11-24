-- Migration: 20261124010000_jarvis_phase2.sql
-- Description: Add Phase 2 columns (projectTag, logDate, amountPaise) and JobApplication model
-- Reversible: YES

-- UP

-- AlterTable: JarvisTask
ALTER TABLE "JarvisTask" ADD COLUMN IF NOT EXISTS "projectTag" TEXT NOT NULL DEFAULT 'personal';
CREATE INDEX IF NOT EXISTS "JarvisTask_projectTag_idx" ON "JarvisTask"("projectTag");

-- AlterTable: HabitLog
ALTER TABLE "HabitLog" ADD COLUMN IF NOT EXISTS "logDate" DATE NOT NULL DEFAULT CURRENT_DATE;
CREATE UNIQUE INDEX IF NOT EXISTS "HabitLog_habitName_logDate_key" ON "HabitLog"("habitName", "logDate");

-- AlterTable: FinanceEntry
ALTER TABLE "FinanceEntry" ADD COLUMN IF NOT EXISTS "amountPaise" INTEGER NOT NULL DEFAULT 0;
ALTER TABLE "FinanceEntry" ALTER COLUMN "amount" SET DEFAULT 0;

-- CreateTable: JobApplication
CREATE TABLE IF NOT EXISTS "JobApplication" (
    "id" TEXT NOT NULL,
    "company" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'applied',
    "appliedAt" TIMESTAMP(3) DEFAULT CURRENT_TIMESTAMP,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JobApplication_pkey" PRIMARY KEY ("id")
);

-- CreateIndex: JobApplication
CREATE INDEX IF NOT EXISTS "JobApplication_status_appliedAt_idx" ON "JobApplication"("status", "appliedAt");

-- DOWN
-- DROP TABLE IF EXISTS "JobApplication";
-- DROP INDEX IF EXISTS "HabitLog_habitName_logDate_key";
-- ALTER TABLE "HabitLog" DROP COLUMN IF EXISTS "logDate";
-- ALTER TABLE "FinanceEntry" DROP COLUMN IF EXISTS "amountPaise";
-- DROP INDEX IF EXISTS "JarvisTask_projectTag_idx";
-- ALTER TABLE "JarvisTask" DROP COLUMN IF EXISTS "projectTag";
