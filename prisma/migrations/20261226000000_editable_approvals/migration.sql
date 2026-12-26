ALTER TABLE "JarvisProposal" ADD COLUMN IF NOT EXISTS "sessionId" TEXT;
ALTER TABLE "JarvisProposal" ADD COLUMN IF NOT EXISTS "originalPayload" JSONB;
ALTER TABLE "JarvisProposal" ADD COLUMN IF NOT EXISTS "draftJson" JSONB;
CREATE INDEX IF NOT EXISTS "JarvisProposal_sessionId_idx"
  ON "JarvisProposal" ("tenantId", "ownerId", "sessionId");
ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "editableApprovalsEnabled" BOOLEAN NOT NULL DEFAULT true;
