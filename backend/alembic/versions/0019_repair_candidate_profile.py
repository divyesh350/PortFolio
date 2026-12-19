"""Restore missing candidate profile fields without replacing existing rows."""

from alembic import op

revision = "0019_repair_candidate_profile"
down_revision = "0018_approval_receipts"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute("""
DO $repair$
BEGIN
  PERFORM set_config('lock_timeout', '5s', true);
  CREATE TABLE IF NOT EXISTS "CandidateApplyProfile" (
    "id" TEXT PRIMARY KEY DEFAULT 'singleton'
  );
  ALTER TABLE "CandidateApplyProfile"
    ADD COLUMN IF NOT EXISTS "fullName" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "email" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "phone" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "location" TEXT NOT NULL DEFAULT '',
    ADD COLUMN IF NOT EXISTS "linkedinUrl" TEXT,
    ADD COLUMN IF NOT EXISTS "githubUrl" TEXT,
    ADD COLUMN IF NOT EXISTS "portfolioUrl" TEXT,
    ADD COLUMN IF NOT EXISTS "yearsExperience" INTEGER,
    ADD COLUMN IF NOT EXISTS "currentTitle" TEXT,
    ADD COLUMN IF NOT EXISTS "noticePeriod" TEXT,
    ADD COLUMN IF NOT EXISTS "expectedSalary" TEXT,
    ADD COLUMN IF NOT EXISTS "workAuthorization" TEXT,
    ADD COLUMN IF NOT EXISTS "customAnswersJson" JSONB,
    ADD COLUMN IF NOT EXISTS "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN IF NOT EXISTS "updatedAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    ADD COLUMN IF NOT EXISTS "targetRoles" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "preferredLocations" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "workModes" TEXT[] NOT NULL DEFAULT ARRAY['remote', 'hybrid', 'onsite']::TEXT[],
    ADD COLUMN IF NOT EXISTS "skills" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN IF NOT EXISTS "targetSalaryMin" INTEGER,
    ADD COLUMN IF NOT EXISTS "targetSalaryCurrency" TEXT NOT NULL DEFAULT 'INR',
    ADD COLUMN IF NOT EXISTS "version" INTEGER NOT NULL DEFAULT 1;
END
$repair$;
""")


def downgrade() -> None:
    # Every column belongs to earlier revisions. Removing any would lose profile data.
    pass
