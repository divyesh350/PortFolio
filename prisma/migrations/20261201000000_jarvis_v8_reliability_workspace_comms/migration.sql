-- Migration: 20261201000000_jarvis_v8_reliability_workspace_comms.sql
-- Description: Additive JARVIS v8 JarvisSettings columns for dynamic user salutation
--              and Google Calendar / Gmail workspace connection metadata.
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-12-01

-- UP
ALTER TABLE "JarvisSettings"
  ADD COLUMN IF NOT EXISTS "preferredAddress" TEXT,
  ADD COLUMN IF NOT EXISTS "googleCalendarSyncId" TEXT,
  ADD COLUMN IF NOT EXISTS "googleConnectedEmail" TEXT;

-- DOWN
-- ALTER TABLE "JarvisSettings"
--   DROP COLUMN IF EXISTS "googleConnectedEmail",
--   DROP COLUMN IF EXISTS "googleCalendarSyncId",
--   DROP COLUMN IF EXISTS "preferredAddress";
