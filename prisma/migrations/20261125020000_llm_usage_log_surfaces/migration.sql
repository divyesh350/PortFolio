-- AlterTable
ALTER TABLE "LlmUsageLog" ADD COLUMN "surface" TEXT NOT NULL DEFAULT 'chat';
ALTER TABLE "LlmUsageLog" ADD COLUMN "operation" TEXT NOT NULL DEFAULT 'completion';
ALTER TABLE "LlmUsageLog" ADD COLUMN "backend" TEXT NOT NULL DEFAULT 'provider';

-- CreateIndex
CREATE INDEX "LlmUsageLog_surface_createdAt_idx" ON "LlmUsageLog"("surface", "createdAt");