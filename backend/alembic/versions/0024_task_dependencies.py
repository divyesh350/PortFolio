"""Scoped task dependencies and scheduling."""

from alembic import op

revision = "0024_task_dependencies"
down_revision = "0023_embedding_health"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        """ALTER TABLE "JarvisTask" ADD COLUMN "startAt" TIMESTAMPTZ, ADD COLUMN "recurrenceRule" TEXT, ADD COLUMN "position" DOUBLE PRECISION NOT NULL DEFAULT 0"""
    )
    op.execute("""CREATE TABLE "TaskDependency" (
 "tenantId" TEXT NOT NULL, "ownerId" TEXT NOT NULL,
 "taskId" TEXT NOT NULL REFERENCES "JarvisTask"(id) ON DELETE CASCADE,
 "dependsOnId" TEXT NOT NULL REFERENCES "JarvisTask"(id) ON DELETE CASCADE,
 PRIMARY KEY ("taskId","dependsOnId"), CHECK ("taskId"<>"dependsOnId")
)""")
    op.execute(
        """CREATE INDEX "TaskDependency_tenantId_ownerId_idx" ON "TaskDependency" ("tenantId","ownerId")"""
    )


def downgrade() -> None:
    op.execute('DROP TABLE "TaskDependency"')
    op.execute(
        'ALTER TABLE "JarvisTask" DROP COLUMN "startAt", DROP COLUMN "recurrenceRule", DROP COLUMN "position"'
    )
