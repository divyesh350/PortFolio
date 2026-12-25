ALTER TABLE "JarvisSettings" ADD COLUMN IF NOT EXISTS "skillLearningEnabled" BOOLEAN NOT NULL DEFAULT false;
ALTER TABLE "JarvisSkill" ADD COLUMN IF NOT EXISTS "currentVersionId" TEXT;
ALTER TABLE "JarvisSkillRun" ADD COLUMN IF NOT EXISTS "skillVersionId" TEXT;
CREATE INDEX IF NOT EXISTS "JarvisSkillRun_skillVersionId_idx" ON "JarvisSkillRun" ("skillVersionId");

CREATE TABLE IF NOT EXISTS "SkillVersion" (
  "id" TEXT NOT NULL,
  "skillId" TEXT NOT NULL REFERENCES "JarvisSkill"("id") ON DELETE CASCADE,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "version" INTEGER NOT NULL,
  "instructionsHash" TEXT NOT NULL,
  "manifest" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "parentVersionId" TEXT,
  "status" TEXT NOT NULL DEFAULT 'draft',
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("id"),
  CONSTRAINT "SkillVersion_skillId_version_key" UNIQUE ("skillId", "version"),
  CONSTRAINT "SkillVersion_status_check" CHECK ("status" IN ('draft','candidate','active','retired'))
);
CREATE INDEX IF NOT EXISTS "SkillVersion_tenant_owner_skill_idx"
  ON "SkillVersion" ("tenantId", "ownerId", "skillId");

CREATE TABLE IF NOT EXISTS "LearningEpisode" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "skillId" TEXT,
  "skillVersionId" TEXT,
  "runId" TEXT NOT NULL,
  "outcome" TEXT NOT NULL,
  "evidenceRefs" JSONB NOT NULL DEFAULT '[]'::jsonb,
  "feedback" TEXT,
  "retentionUntil" TIMESTAMPTZ,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "LearningEpisode_tenant_owner_created_idx"
  ON "LearningEpisode" ("tenantId", "ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS "LearningEpisode_runId_idx" ON "LearningEpisode" ("runId");

CREATE TABLE IF NOT EXISTS "EvaluationResult" (
  "id" TEXT NOT NULL,
  "tenantId" TEXT NOT NULL,
  "ownerId" TEXT NOT NULL,
  "datasetVersion" TEXT NOT NULL,
  "candidateVersionId" TEXT NOT NULL,
  "metrics" JSONB NOT NULL DEFAULT '{}'::jsonb,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  PRIMARY KEY ("id")
);
CREATE INDEX IF NOT EXISTS "EvaluationResult_tenant_owner_created_idx"
  ON "EvaluationResult" ("tenantId", "ownerId", "createdAt");
CREATE INDEX IF NOT EXISTS "EvaluationResult_candidateVersionId_idx"
  ON "EvaluationResult" ("candidateVersionId");
