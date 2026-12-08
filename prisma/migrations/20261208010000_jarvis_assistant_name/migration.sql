-- Migration: 20261208010000_jarvis_assistant_name.sql
-- Description: Additive JarvisSettings.assistantName column for customizable AI assistant display name (default: JARVIS)
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-12-08

-- UP
ALTER TABLE "JarvisSettings"
  ADD COLUMN IF NOT EXISTS "assistantName" TEXT NOT NULL DEFAULT 'JARVIS';

-- DOWN
-- ALTER TABLE "JarvisSettings"
--   DROP COLUMN IF EXISTS "assistantName";
