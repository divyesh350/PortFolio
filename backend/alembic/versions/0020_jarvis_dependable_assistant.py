"""Add private memory metadata, tombstones, turn idempotency, and account scoping."""

from alembic import op

revision = "0020_jarvis_dependable_assistant"
down_revision = "0019_repair_candidate_profile"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
DO $upgrade$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);

  ALTER TABLE "KnowledgeEmbedding"
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "factType" TEXT NOT NULL DEFAULT 'fact',
    ADD COLUMN IF NOT EXISTS "status" TEXT NOT NULL DEFAULT 'confirmed',
    ADD COLUMN IF NOT EXISTS "subjectKey" TEXT,
    ADD COLUMN IF NOT EXISTS "confidence" DOUBLE PRECISION,
    ADD COLUMN IF NOT EXISTS "effectiveDate" TIMESTAMP(3),
    ADD COLUMN IF NOT EXISTS "sourceMessageId" TEXT,
    ADD COLUMN IF NOT EXISTS "sourceSeq" BIGINT,
    ADD COLUMN IF NOT EXISTS "evidenceQuote" TEXT;

  CREATE TABLE IF NOT EXISTS "MemoryTombstone" (
    "id" TEXT PRIMARY KEY,
    "ownerId" TEXT NOT NULL DEFAULT 'default',
    "tenantId" TEXT NOT NULL DEFAULT 'default',
    "scope" TEXT NOT NULL,
    "targetKey" TEXT NOT NULL,
    "deletedBefore" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP
  );

  ALTER TABLE "JarvisChatSession"
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "isTemporary" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS "memoryEnabled" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN IF NOT EXISTS "summaryText" TEXT,
    ADD COLUMN IF NOT EXISTS "summaryUpToCreatedAt" TIMESTAMP(3);

  ALTER TABLE "JarvisMessage"
    ADD COLUMN IF NOT EXISTS "clientTurnId" TEXT,
    ADD COLUMN IF NOT EXISTS "memoryStatus" TEXT,
    ADD COLUMN IF NOT EXISTS "memoryReceiptJson" JSONB;

  ALTER TABLE "JarvisExecutionRun"
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "sessionId" TEXT;

  ALTER TABLE "JarvisProposal"
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT NOT NULL DEFAULT 'default';

  ALTER TABLE "JarvisArtifact"
    ADD COLUMN IF NOT EXISTS "ownerId" TEXT NOT NULL DEFAULT 'default',
    ADD COLUMN IF NOT EXISTS "tenantId" TEXT NOT NULL DEFAULT 'default';

  CREATE INDEX IF NOT EXISTS "KnowledgeEmbedding_tenant_owner_active_status_idx"
    ON "KnowledgeEmbedding" ("tenantId", "ownerId", "isActive", "status");
  CREATE INDEX IF NOT EXISTS "KnowledgeEmbedding_tenant_owner_subjectKey_idx"
    ON "KnowledgeEmbedding" ("tenantId", "ownerId", "subjectKey");
  CREATE INDEX IF NOT EXISTS "KnowledgeEmbedding_tenant_owner_sourceMsg_idx"
    ON "KnowledgeEmbedding" ("tenantId", "ownerId", "sourceMessageId");
  CREATE INDEX IF NOT EXISTS "MemoryTombstone_tenant_owner_scope_target_idx"
    ON "MemoryTombstone" ("tenantId", "ownerId", "scope", "targetKey");
  CREATE INDEX IF NOT EXISTS "JarvisChatSession_tenant_owner_order_idx"
    ON "JarvisChatSession" ("tenantId", "ownerId", "archived", "pinned", "lastMessageAt");
  CREATE INDEX IF NOT EXISTS "JarvisMessage_sessionId_clientTurnId_idx"
    ON "JarvisMessage" ("sessionId", "clientTurnId");
  CREATE INDEX IF NOT EXISTS "JarvisExecutionRun_tenant_owner_session_started_idx"
    ON "JarvisExecutionRun" ("tenantId", "ownerId", "sessionId", "startedAt" DESC);
  CREATE INDEX IF NOT EXISTS "JarvisProposal_tenant_owner_status_expires_idx"
    ON "JarvisProposal" ("tenantId", "ownerId", "status", "expiresAt");
  CREATE INDEX IF NOT EXISTS "JarvisArtifact_tenant_owner_archived_created_idx"
    ON "JarvisArtifact" ("tenantId", "ownerId", "isArchived", "createdAt" DESC);
END
$upgrade$;
""")


def downgrade() -> None:
    op.execute("""
DO $downgrade$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  DROP INDEX IF EXISTS "JarvisArtifact_tenant_owner_archived_created_idx";
  DROP INDEX IF EXISTS "JarvisProposal_tenant_owner_status_expires_idx";
  DROP INDEX IF EXISTS "JarvisExecutionRun_tenant_owner_session_started_idx";
  DROP INDEX IF EXISTS "JarvisMessage_sessionId_clientTurnId_idx";
  DROP INDEX IF EXISTS "JarvisChatSession_tenant_owner_order_idx";
  DROP INDEX IF EXISTS "MemoryTombstone_tenant_owner_scope_target_idx";
  DROP INDEX IF EXISTS "KnowledgeEmbedding_tenant_owner_sourceMsg_idx";
  DROP INDEX IF EXISTS "KnowledgeEmbedding_tenant_owner_subjectKey_idx";
  DROP INDEX IF EXISTS "KnowledgeEmbedding_tenant_owner_active_status_idx";

  DROP TABLE IF EXISTS "MemoryTombstone";
  ALTER TABLE "JarvisArtifact" DROP COLUMN IF EXISTS "tenantId", DROP COLUMN IF EXISTS "ownerId";
  ALTER TABLE "JarvisProposal" DROP COLUMN IF EXISTS "tenantId", DROP COLUMN IF EXISTS "ownerId";
  ALTER TABLE "JarvisExecutionRun"
    DROP COLUMN IF EXISTS "sessionId",
    DROP COLUMN IF EXISTS "tenantId",
    DROP COLUMN IF EXISTS "ownerId";
  ALTER TABLE "JarvisMessage"
    DROP COLUMN IF EXISTS "memoryReceiptJson",
    DROP COLUMN IF EXISTS "memoryStatus",
    DROP COLUMN IF EXISTS "clientTurnId";
  ALTER TABLE "JarvisChatSession"
    DROP COLUMN IF EXISTS "summaryUpToCreatedAt",
    DROP COLUMN IF EXISTS "summaryText",
    DROP COLUMN IF EXISTS "memoryEnabled",
    DROP COLUMN IF EXISTS "isTemporary",
    DROP COLUMN IF EXISTS "tenantId",
    DROP COLUMN IF EXISTS "ownerId";
  ALTER TABLE "KnowledgeEmbedding"
    DROP COLUMN IF EXISTS "evidenceQuote",
    DROP COLUMN IF EXISTS "sourceSeq",
    DROP COLUMN IF EXISTS "sourceMessageId",
    DROP COLUMN IF EXISTS "effectiveDate",
    DROP COLUMN IF EXISTS "confidence",
    DROP COLUMN IF EXISTS "subjectKey",
    DROP COLUMN IF EXISTS "status",
    DROP COLUMN IF EXISTS "factType",
    DROP COLUMN IF EXISTS "tenantId",
    DROP COLUMN IF EXISTS "ownerId";
END
$downgrade$;
""")
