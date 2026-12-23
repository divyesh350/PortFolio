ALTER TABLE "KnowledgeEmbedding"
 ADD COLUMN "embeddingVersion" INTEGER NOT NULL DEFAULT 1,
 ADD COLUMN "embeddingError" TEXT,
 ADD COLUMN "embeddingAttempts" INTEGER NOT NULL DEFAULT 0,
 ADD COLUMN "embeddingRetryAt" TIMESTAMPTZ;
ALTER TABLE "JarvisSettings" ALTER COLUMN "pairedEdgeVoiceId" SET DEFAULT 'en-IN-NeerjaNeural';
