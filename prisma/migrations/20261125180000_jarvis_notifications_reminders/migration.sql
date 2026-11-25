-- Migration: 20261125180000_jarvis_notifications_reminders.sql
-- Description: Extend Reminder with source/category/related entity metadata and lastDispatchedAt;
--              create JarvisNotification table for persistent dual-channel Website + Telegram alerts.
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-11-25

-- UP
ALTER TABLE "Reminder"
  ADD COLUMN IF NOT EXISTS "source" TEXT NOT NULL DEFAULT 'ai',
  ADD COLUMN IF NOT EXISTS "category" TEXT NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS "relatedTaskId" TEXT,
  ADD COLUMN IF NOT EXISTS "relatedHabitName" TEXT,
  ADD COLUMN IF NOT EXISTS "lastDispatchedAt" TIMESTAMP(3);

CREATE TABLE IF NOT EXISTS "JarvisNotification" (
  "id" TEXT NOT NULL,
  "dedupeKey" TEXT NOT NULL,
  "kind" TEXT NOT NULL,
  "title" TEXT NOT NULL,
  "body" TEXT NOT NULL,
  "priority" TEXT NOT NULL DEFAULT 'normal',
  "actionHref" TEXT,
  "sourceType" TEXT,
  "sourceId" TEXT,
  "aiGenerated" BOOLEAN NOT NULL DEFAULT false,
  "webReadAt" TIMESTAMP(3),
  "webDismissedAt" TIMESTAMP(3),
  "telegramSentAt" TIMESTAMP(3),
  "telegramError" TEXT,
  "metadata" JSONB,
  "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

  CONSTRAINT "JarvisNotification_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX IF NOT EXISTS "JarvisNotification_dedupeKey_key"
  ON "JarvisNotification"("dedupeKey");

CREATE INDEX IF NOT EXISTS "JarvisNotification_webDismissedAt_webReadAt_createdAt_idx"
  ON "JarvisNotification"("webDismissedAt", "webReadAt", "createdAt");

CREATE INDEX IF NOT EXISTS "JarvisNotification_kind_createdAt_idx"
  ON "JarvisNotification"("kind", "createdAt");

-- DOWN
-- DROP INDEX IF EXISTS "JarvisNotification_kind_createdAt_idx";
-- DROP INDEX IF EXISTS "JarvisNotification_webDismissedAt_webReadAt_createdAt_idx";
-- DROP INDEX IF EXISTS "JarvisNotification_dedupeKey_key";
-- DROP TABLE IF EXISTS "JarvisNotification";
-- ALTER TABLE "Reminder"
--   DROP COLUMN IF EXISTS "lastDispatchedAt",
--   DROP COLUMN IF EXISTS "relatedHabitName",
--   DROP COLUMN IF EXISTS "relatedTaskId",
--   DROP COLUMN IF EXISTS "category",
--   DROP COLUMN IF EXISTS "source";
