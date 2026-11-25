-- Migration: 20261125000000_jarvis_operator.sql
-- Description: Add JarvisProposal, LifeGoal, HabitDefinition, ScheduleWindow tables and JarvisMessage.metadata
-- Reversible: YES

-- UP

-- AlterTable: JarvisMessage
ALTER TABLE "JarvisMessage" ADD COLUMN IF NOT EXISTS "metadata" JSONB;

-- CreateTable: JarvisProposal
CREATE TABLE IF NOT EXISTS "JarvisProposal" (
    "id" TEXT NOT NULL,
    "source" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "summary" TEXT NOT NULL,
    "payload" JSONB NOT NULL,
    "payloadHash" TEXT NOT NULL,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "expiresAt" TIMESTAMP(3) NOT NULL,
    "resolvedAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JarvisProposal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "JarvisProposal_status_expiresAt_idx" ON "JarvisProposal"("status", "expiresAt");
CREATE INDEX IF NOT EXISTS "JarvisProposal_kind_payloadHash_status_idx" ON "JarvisProposal"("kind", "payloadHash", "status");
CREATE UNIQUE INDEX IF NOT EXISTS "idx_jarvis_proposal_pending_dedup" ON "JarvisProposal" ("kind", "payloadHash") WHERE "status" = 'pending';

-- CreateTable: LifeGoal
CREATE TABLE IF NOT EXISTS "LifeGoal" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "target" DOUBLE PRECISION,
    "current" DOUBLE PRECISION,
    "unit" TEXT,
    "note" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LifeGoal_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "LifeGoal_kind_idx" ON "LifeGoal"("kind");

-- CreateTable: HabitDefinition
CREATE TABLE IF NOT EXISTS "HabitDefinition" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "description" TEXT,
    "targetDays" INTEGER NOT NULL DEFAULT 7,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "sortOrder" INTEGER NOT NULL DEFAULT 0,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "HabitDefinition_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "HabitDefinition_name_key" ON "HabitDefinition"("name");
CREATE INDEX IF NOT EXISTS "HabitDefinition_isActive_sortOrder_idx" ON "HabitDefinition"("isActive", "sortOrder");

-- CreateTable: ScheduleWindow
CREATE TABLE IF NOT EXISTS "ScheduleWindow" (
    "id" TEXT NOT NULL,
    "name" TEXT NOT NULL,
    "kind" TEXT NOT NULL,
    "weekdays" TEXT[] NOT NULL,
    "startTime" TEXT NOT NULL,
    "endTime" TEXT,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ScheduleWindow_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "ScheduleWindow_name_key" ON "ScheduleWindow"("name");
CREATE INDEX IF NOT EXISTS "ScheduleWindow_kind_isActive_idx" ON "ScheduleWindow"("kind", "isActive");

-- DOWN
-- DROP TABLE IF EXISTS "ScheduleWindow";
-- DROP TABLE IF EXISTS "HabitDefinition";
-- DROP TABLE IF EXISTS "LifeGoal";
-- DROP INDEX IF EXISTS "idx_jarvis_proposal_pending_dedup";
-- DROP TABLE IF EXISTS "JarvisProposal";
-- ALTER TABLE "JarvisMessage" DROP COLUMN IF EXISTS "metadata";
