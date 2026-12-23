ALTER TABLE "JarvisTask" ADD COLUMN "startAt" TIMESTAMPTZ, ADD COLUMN "recurrenceRule" TEXT, ADD COLUMN "position" DOUBLE PRECISION NOT NULL DEFAULT 0;
CREATE TABLE "TaskDependency" (
 "tenantId" TEXT NOT NULL, "ownerId" TEXT NOT NULL,
 "taskId" TEXT NOT NULL REFERENCES "JarvisTask"(id) ON DELETE CASCADE,
 "dependsOnId" TEXT NOT NULL REFERENCES "JarvisTask"(id) ON DELETE CASCADE,
 PRIMARY KEY ("taskId","dependsOnId"), CHECK ("taskId"<>"dependsOnId")
);
CREATE INDEX "TaskDependency_tenantId_ownerId_idx" ON "TaskDependency" ("tenantId","ownerId");
