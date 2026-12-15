CREATE TABLE IF NOT EXISTS "JarvisChatSession" (
  "id" TEXT NOT NULL PRIMARY KEY,
  "title" TEXT NOT NULL DEFAULT 'New Chat',
  "agentId" TEXT NOT NULL DEFAULT 'auto',
  "pinned" BOOLEAN NOT NULL DEFAULT FALSE,
  "archived" BOOLEAN NOT NULL DEFAULT FALSE,
  "lastMessageAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  "updatedAt" TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS "JarvisChatSession_archived_pinned_lastMessageAt_idx"
  ON "JarvisChatSession" ("archived", "pinned", "lastMessageAt");

ALTER TABLE "JarvisMessage"
  ADD COLUMN IF NOT EXISTS "sessionId" TEXT REFERENCES "JarvisChatSession"("id") ON DELETE CASCADE;

CREATE INDEX IF NOT EXISTS "JarvisMessage_sessionId_createdAt_idx"
  ON "JarvisMessage" ("sessionId", "createdAt");
