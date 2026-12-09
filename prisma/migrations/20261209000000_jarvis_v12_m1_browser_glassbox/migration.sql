-- Additive M1 schema fields for Glass-Box & Smart Browser Orchestrator
ALTER TABLE "JarvisSettings"
  ADD COLUMN IF NOT EXISTS "browserLaunchDefault" TEXT NOT NULL DEFAULT 'ask';

ALTER TABLE "BrowserSession"
  ADD COLUMN IF NOT EXISTS "sessionKind" TEXT NOT NULL DEFAULT 'general',
  ADD COLUMN IF NOT EXISTS "targetUrl" TEXT;
