"""Track memory embedding health and format."""

from alembic import op

revision = "0023_embedding_health"
down_revision = "0022_jarvis_decision"
branch_labels = None
depends_on = None


def upgrade() -> None:
    op.execute(
        'ALTER TABLE "JarvisSettings" ALTER COLUMN "pairedEdgeVoiceId" SET DEFAULT \'en-IN-NeerjaNeural\';'
    )
    op.execute("""ALTER TABLE "KnowledgeEmbedding"
 ADD COLUMN "embeddingVersion" INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN "embeddingError" TEXT,
 ADD COLUMN "embeddingAttempts" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "embeddingRetryAt" TIMESTAMPTZ;
""")


def downgrade() -> None:
    op.execute(
        'ALTER TABLE "JarvisSettings" ALTER COLUMN "pairedEdgeVoiceId" SET DEFAULT \'en-US-ChristopherNeural\';'
    )
    op.execute(
        'ALTER TABLE "KnowledgeEmbedding" DROP COLUMN "embeddingVersion", DROP COLUMN "embeddingError", DROP COLUMN "embeddingAttempts", DROP COLUMN "embeddingRetryAt"'
    )
