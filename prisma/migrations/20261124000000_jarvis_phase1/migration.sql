-- Migration: 20261124000000_jarvis_phase1.sql
-- Description: Add JARVIS Phase 1 models, pgvector extension, HNSW index, and partial unique index on active persona
-- Reversible: YES

-- UP
CREATE EXTENSION IF NOT EXISTS vector;

-- CreateTable
CREATE TABLE "PersonaConfig" (
    "id" TEXT NOT NULL,
    "version" INTEGER NOT NULL,
    "systemPrompt" TEXT NOT NULL,
    "changeSummary" TEXT NOT NULL,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "PersonaConfig_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "KnowledgeEmbedding" (
    "id" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "embeddingModel" TEXT NOT NULL DEFAULT 'gemini-embedding-2',
    "dimensions" INTEGER NOT NULL DEFAULT 768,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "embedding" vector(768),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "KnowledgeEmbedding_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JarvisMessage" (
    "id" TEXT NOT NULL,
    "role" TEXT NOT NULL,
    "content" TEXT NOT NULL,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "JarvisMessage_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "JarvisTask" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "description" TEXT,
    "status" TEXT NOT NULL DEFAULT 'pending',
    "priority" TEXT NOT NULL DEFAULT 'medium',
    "dueDate" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "JarvisTask_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "HabitLog" (
    "id" TEXT NOT NULL,
    "habitName" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "completed" BOOLEAN NOT NULL DEFAULT true,
    "notes" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "HabitLog_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "FinanceEntry" (
    "id" TEXT NOT NULL,
    "amount" DOUBLE PRECISION NOT NULL,
    "type" TEXT NOT NULL,
    "category" TEXT NOT NULL,
    "description" TEXT NOT NULL,
    "date" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "FinanceEntry_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "Reminder" (
    "id" TEXT NOT NULL,
    "title" TEXT NOT NULL,
    "dueAt" TIMESTAMP(3) NOT NULL,
    "isCompleted" BOOLEAN NOT NULL DEFAULT false,
    "bullmqJobId" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Reminder_pkey" PRIMARY KEY ("id")
);

-- CreateTable
CREATE TABLE "LlmUsageLog" (
    "id" TEXT NOT NULL,
    "provider" TEXT NOT NULL,
    "model" TEXT NOT NULL,
    "tier" TEXT NOT NULL,
    "promptTokens" INTEGER NOT NULL DEFAULT 0,
    "completionTokens" INTEGER NOT NULL DEFAULT 0,
    "totalTokens" INTEGER NOT NULL DEFAULT 0,
    "latencyMs" INTEGER NOT NULL,
    "statusCode" INTEGER NOT NULL,
    "errorMessage" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "LlmUsageLog_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE UNIQUE INDEX "PersonaConfig_version_key" ON "PersonaConfig"("version");

-- CreateIndex
CREATE INDEX "PersonaConfig_isActive_idx" ON "PersonaConfig"("isActive");

-- Partial unique index: only one active persona at any time
CREATE UNIQUE INDEX "idx_persona_single_active" ON "PersonaConfig" ("isActive") WHERE "isActive" = true;

-- CreateIndex
CREATE INDEX "KnowledgeEmbedding_isActive_category_idx" ON "KnowledgeEmbedding"("isActive", "category");

-- CreateIndex
CREATE INDEX "KnowledgeEmbedding_embeddingModel_idx" ON "KnowledgeEmbedding"("embeddingModel");

-- HNSW vector cosine similarity index
CREATE INDEX "idx_knowledge_embedding_hnsw" ON "KnowledgeEmbedding" USING hnsw (embedding vector_cosine_ops);

-- CreateIndex
CREATE INDEX "JarvisMessage_createdAt_idx" ON "JarvisMessage"("createdAt");

-- CreateIndex
CREATE INDEX "JarvisTask_status_priority_idx" ON "JarvisTask"("status", "priority");

-- CreateIndex
CREATE INDEX "HabitLog_habitName_date_idx" ON "HabitLog"("habitName", "date");

-- CreateIndex
CREATE INDEX "FinanceEntry_type_category_date_idx" ON "FinanceEntry"("type", "category", "date");

-- CreateIndex
CREATE INDEX "Reminder_dueAt_isCompleted_idx" ON "Reminder"("dueAt", "isCompleted");

-- CreateIndex
CREATE INDEX "LlmUsageLog_provider_model_createdAt_idx" ON "LlmUsageLog"("provider", "model", "createdAt");

-- DOWN
-- DROP INDEX IF EXISTS "idx_knowledge_embedding_hnsw";
-- DROP INDEX IF EXISTS "idx_persona_single_active";
-- DROP TABLE IF EXISTS "LlmUsageLog";
-- DROP TABLE IF EXISTS "Reminder";
-- DROP TABLE IF EXISTS "FinanceEntry";
-- DROP TABLE IF EXISTS "HabitLog";
-- DROP TABLE IF EXISTS "JarvisTask";
-- DROP TABLE IF EXISTS "JarvisMessage";
-- DROP TABLE IF EXISTS "KnowledgeEmbedding";
-- DROP TABLE IF EXISTS "PersonaConfig";
