-- Migration: 20261129000000_jarvis_v7_life_os.sql
-- Description: Additive JARVIS v7 Second Brain Life OS schema foundation:
--              - New models: LifeArea, WorkspaceProject, TaskSubtask, FinanceBudget, RecurringCommitment
--              - Additive upgrades on LifeGoal, JarvisTask, HabitDefinition preserving live v6 rows
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-11-28

-- UP
CREATE TABLE IF NOT EXISTS "LifeArea" (
  "id" TEXT NOT NULL,
  "slug" TEXT NOT NULL,
  "name" TEXT NOT NULL,
  "icon" TEXT NOT NULL DEFAULT 'compass',
  "colorToken" TEXT NOT NULL DEFAULT 'gold',
  "description" TEXT,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "isArchived" BOOLEAN NOT NULL DEFAULT false,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "LifeArea_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "LifeArea_slug_key"
  ON "LifeArea"("slug");

CREATE INDEX IF NOT EXISTS "LifeArea_isArchived_sortOrder_idx"
  ON "LifeArea"("isArchived", "sortOrder");

ALTER TABLE "LifeGoal"
  ADD COLUMN IF NOT EXISTS "horizon" TEXT NOT NULL DEFAULT 'short',
  ADD COLUMN IF NOT EXISTS "goalType" TEXT NOT NULL DEFAULT 'numeric',
  ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'active',
  ADD COLUMN IF NOT EXISTS "targetDate" TIMESTAMP(3),
  ADD COLUMN IF NOT EXISTS "areaId" TEXT,
  ADD COLUMN IF NOT EXISTS "parentGoalId" TEXT;

CREATE INDEX IF NOT EXISTS "LifeGoal_horizon_status_idx"
  ON "LifeGoal"("horizon", "status");

CREATE INDEX IF NOT EXISTS "LifeGoal_areaId_idx"
  ON "LifeGoal"("areaId");

CREATE INDEX IF NOT EXISTS "LifeGoal_parentGoalId_idx"
  ON "LifeGoal"("parentGoalId");

DO $$
BEGIN
  ALTER TABLE "LifeGoal"
    ADD CONSTRAINT "LifeGoal_areaId_fkey"
    FOREIGN KEY ("areaId") REFERENCES "LifeArea"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "LifeGoal"
    ADD CONSTRAINT "LifeGoal_parentGoalId_fkey"
    FOREIGN KEY ("parentGoalId") REFERENCES "LifeGoal"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "WorkspaceProject" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "summary" TEXT,
  "status" TEXT NOT NULL DEFAULT 'active',
  "priority" TEXT NOT NULL DEFAULT 'medium',
  "targetDate" TIMESTAMP(3),
  "areaId" TEXT,
  "goalId" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "WorkspaceProject_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "WorkspaceProject_status_areaId_idx"
  ON "WorkspaceProject"("status", "areaId");

CREATE INDEX IF NOT EXISTS "WorkspaceProject_goalId_idx"
  ON "WorkspaceProject"("goalId");

DO $$
BEGIN
  ALTER TABLE "WorkspaceProject"
    ADD CONSTRAINT "WorkspaceProject_areaId_fkey"
    FOREIGN KEY ("areaId") REFERENCES "LifeArea"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "WorkspaceProject"
    ADD CONSTRAINT "WorkspaceProject_goalId_fkey"
    FOREIGN KEY ("goalId") REFERENCES "LifeGoal"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "HabitDefinition"
  ADD COLUMN IF NOT EXISTS "cadence" TEXT NOT NULL DEFAULT 'daily',
  ADD COLUMN IF NOT EXISTS "scheduledDays" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  ADD COLUMN IF NOT EXISTS "targetPerWeek" INTEGER NOT NULL DEFAULT 7,
  ADD COLUMN IF NOT EXISTS "areaId" TEXT,
  ADD COLUMN IF NOT EXISTS "goalId" TEXT;

CREATE INDEX IF NOT EXISTS "HabitDefinition_areaId_idx"
  ON "HabitDefinition"("areaId");

CREATE INDEX IF NOT EXISTS "HabitDefinition_goalId_idx"
  ON "HabitDefinition"("goalId");

DO $$
BEGIN
  ALTER TABLE "HabitDefinition"
    ADD CONSTRAINT "HabitDefinition_areaId_fkey"
    FOREIGN KEY ("areaId") REFERENCES "LifeArea"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "HabitDefinition"
    ADD CONSTRAINT "HabitDefinition_goalId_fkey"
    FOREIGN KEY ("goalId") REFERENCES "LifeGoal"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

ALTER TABLE "JarvisTask"
  ADD COLUMN IF NOT EXISTS "estimatedMinutes" INTEGER,
  ADD COLUMN IF NOT EXISTS "workspaceProjectId" TEXT,
  ADD COLUMN IF NOT EXISTS "goalId" TEXT;

CREATE INDEX IF NOT EXISTS "JarvisTask_workspaceProjectId_idx"
  ON "JarvisTask"("workspaceProjectId");

CREATE INDEX IF NOT EXISTS "JarvisTask_goalId_idx"
  ON "JarvisTask"("goalId");

DO $$
BEGIN
  ALTER TABLE "JarvisTask"
    ADD CONSTRAINT "JarvisTask_workspaceProjectId_fkey"
    FOREIGN KEY ("workspaceProjectId") REFERENCES "WorkspaceProject"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

DO $$
BEGIN
  ALTER TABLE "JarvisTask"
    ADD CONSTRAINT "JarvisTask_goalId_fkey"
    FOREIGN KEY ("goalId") REFERENCES "LifeGoal"("id")
    ON DELETE SET NULL ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "TaskSubtask" (
  "id" TEXT NOT NULL,
  "taskId" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "isCompleted" BOOLEAN NOT NULL DEFAULT false,
  "sortOrder" INTEGER NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "TaskSubtask_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "TaskSubtask_taskId_sortOrder_idx"
  ON "TaskSubtask"("taskId", "sortOrder");

DO $$
BEGIN
  ALTER TABLE "TaskSubtask"
    ADD CONSTRAINT "TaskSubtask_taskId_fkey"
    FOREIGN KEY ("taskId") REFERENCES "JarvisTask"("id")
    ON DELETE CASCADE ON UPDATE CASCADE;
EXCEPTION
  WHEN duplicate_object THEN NULL;
END $$;

CREATE TABLE IF NOT EXISTS "FinanceBudget" (
  "id" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "monthlyLimitPaise" INTEGER NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "FinanceBudget_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "FinanceBudget_category_key"
  ON "FinanceBudget"("category");

CREATE TABLE IF NOT EXISTS "RecurringCommitment" (
  "id" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "category" TEXT NOT NULL,
  "amountPaise" INTEGER NOT NULL,
  "dayOfMonth" INTEGER NOT NULL,
  "isActive" BOOLEAN NOT NULL DEFAULT true,
  "note" TEXT,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL,

  CONSTRAINT "RecurringCommitment_pkey" PRIMARY KEY ("id")
);

CREATE INDEX IF NOT EXISTS "RecurringCommitment_isActive_dayOfMonth_idx"
  ON "RecurringCommitment"("isActive", "dayOfMonth");

-- DOWN
-- DROP INDEX IF EXISTS "RecurringCommitment_isActive_dayOfMonth_idx";
-- DROP TABLE IF EXISTS "RecurringCommitment";
-- DROP INDEX IF EXISTS "FinanceBudget_category_key";
-- DROP TABLE IF EXISTS "FinanceBudget";
-- ALTER TABLE "TaskSubtask" DROP CONSTRAINT IF EXISTS "TaskSubtask_taskId_fkey";
-- DROP INDEX IF EXISTS "TaskSubtask_taskId_sortOrder_idx";
-- DROP TABLE IF EXISTS "TaskSubtask";
-- ALTER TABLE "JarvisTask" DROP CONSTRAINT IF EXISTS "JarvisTask_goalId_fkey";
-- ALTER TABLE "JarvisTask" DROP CONSTRAINT IF EXISTS "JarvisTask_workspaceProjectId_fkey";
-- DROP INDEX IF EXISTS "JarvisTask_goalId_idx";
-- DROP INDEX IF EXISTS "JarvisTask_workspaceProjectId_idx";
-- ALTER TABLE "JarvisTask"
--   DROP COLUMN IF EXISTS "goalId",
--   DROP COLUMN IF EXISTS "workspaceProjectId",
--   DROP COLUMN IF EXISTS "estimatedMinutes";
-- ALTER TABLE "HabitDefinition" DROP CONSTRAINT IF EXISTS "HabitDefinition_goalId_fkey";
-- ALTER TABLE "HabitDefinition" DROP CONSTRAINT IF EXISTS "HabitDefinition_areaId_fkey";
-- DROP INDEX IF EXISTS "HabitDefinition_goalId_idx";
-- DROP INDEX IF EXISTS "HabitDefinition_areaId_idx";
-- ALTER TABLE "HabitDefinition"
--   DROP COLUMN IF EXISTS "goalId",
--   DROP COLUMN IF EXISTS "areaId",
--   DROP COLUMN IF EXISTS "targetPerWeek",
--   DROP COLUMN IF EXISTS "scheduledDays",
--   DROP COLUMN IF EXISTS "cadence";
-- ALTER TABLE "WorkspaceProject" DROP CONSTRAINT IF EXISTS "WorkspaceProject_goalId_fkey";
-- ALTER TABLE "WorkspaceProject" DROP CONSTRAINT IF EXISTS "WorkspaceProject_areaId_fkey";
-- DROP INDEX IF EXISTS "WorkspaceProject_goalId_idx";
-- DROP INDEX IF EXISTS "WorkspaceProject_status_areaId_idx";
-- DROP TABLE IF EXISTS "WorkspaceProject";
-- ALTER TABLE "LifeGoal" DROP CONSTRAINT IF EXISTS "LifeGoal_parentGoalId_fkey";
-- ALTER TABLE "LifeGoal" DROP CONSTRAINT IF EXISTS "LifeGoal_areaId_fkey";
-- DROP INDEX IF EXISTS "LifeGoal_parentGoalId_idx";
-- DROP INDEX IF EXISTS "LifeGoal_areaId_idx";
-- DROP INDEX IF EXISTS "LifeGoal_horizon_status_idx";
-- ALTER TABLE "LifeGoal"
--   DROP COLUMN IF EXISTS "parentGoalId",
--   DROP COLUMN IF EXISTS "areaId",
--   DROP COLUMN IF EXISTS "targetDate",
--   DROP COLUMN IF EXISTS "status",
--   DROP COLUMN IF EXISTS "goalType",
--   DROP COLUMN IF EXISTS "horizon";
-- DROP INDEX IF EXISTS "LifeArea_isArchived_sortOrder_idx";
-- DROP INDEX IF EXISTS "LifeArea_slug_key";
-- DROP TABLE IF EXISTS "LifeArea";
