-- Migration: 20261125040000_jarvis_murf_voice.sql
-- Description: Rename JarvisSettings.elevenLabsVoiceId to activeVoiceId and normalize legacy elevenlabs provider rows to edge
-- Reversible: YES
-- Author: Divyesh
-- Date: 2026-11-25

-- UP
ALTER TABLE "JarvisSettings"
  RENAME COLUMN "elevenLabsVoiceId" TO "activeVoiceId";

UPDATE "JarvisSettings"
SET "activeVoiceProvider" = 'edge',
    "activeVoiceId" = NULL
WHERE "activeVoiceProvider" = 'elevenlabs';

-- DOWN
-- ALTER TABLE "JarvisSettings"
--   RENAME COLUMN "activeVoiceId" TO "elevenLabsVoiceId";
