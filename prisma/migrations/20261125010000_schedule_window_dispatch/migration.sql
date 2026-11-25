-- Migration: 20261125010000_schedule_window_dispatch.sql
-- Description: Switch BriefingDispatch uniqueness from (kind, dispatchDate) to (windowId, dispatchDate)
--              so every scheduled tick deduplicates by ScheduleWindow id and Asia/Kolkata date.
-- Reversible: YES

-- UP
DO $$
BEGIN
  IF EXISTS (
    SELECT 1
    FROM information_schema.columns
    WHERE table_schema = 'public'
      AND table_name = 'BriefingDispatch'
      AND column_name = 'kind'
  ) THEN
    ALTER TABLE "BriefingDispatch" ADD COLUMN IF NOT EXISTS "windowId" TEXT;
    UPDATE "BriefingDispatch" SET "windowId" = "kind" WHERE "windowId" IS NULL;
    ALTER TABLE "BriefingDispatch" ALTER COLUMN "windowId" SET NOT NULL;
    DROP INDEX IF EXISTS "BriefingDispatch_kind_dispatchDate_key";
    ALTER TABLE "BriefingDispatch" DROP COLUMN IF EXISTS "kind";
  END IF;
END $$;

CREATE UNIQUE INDEX IF NOT EXISTS "BriefingDispatch_windowId_dispatchDate_key"
  ON "BriefingDispatch"("windowId", "dispatchDate");

-- DOWN
-- DROP INDEX IF EXISTS "BriefingDispatch_windowId_dispatchDate_key";
-- ALTER TABLE "BriefingDispatch" ADD COLUMN IF NOT EXISTS "kind" TEXT;
-- UPDATE "BriefingDispatch" SET "kind" = "windowId" WHERE "kind" IS NULL;
-- ALTER TABLE "BriefingDispatch" ALTER COLUMN "kind" SET NOT NULL;
-- ALTER TABLE "BriefingDispatch" DROP COLUMN IF EXISTS "windowId";
-- CREATE UNIQUE INDEX IF NOT EXISTS "BriefingDispatch_kind_dispatchDate_key" ON "BriefingDispatch"("kind", "dispatchDate");
