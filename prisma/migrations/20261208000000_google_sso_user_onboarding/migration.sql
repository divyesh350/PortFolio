-- CreateTable
CREATE TABLE "User" (
    "id" TEXT NOT NULL,
    "email" TEXT NOT NULL,
    "name" TEXT,
    "avatarUrl" TEXT,
    "googleSub" TEXT,
    "role" TEXT NOT NULL DEFAULT 'waitlist',
    "status" TEXT NOT NULL DEFAULT 'waitlist',
    "onboardingStep" INTEGER NOT NULL DEFAULT 1,
    "onboardingCompletedAt" TIMESTAMP(3),
    "onboardingAnswersJson" JSONB,
    "saasWaitlistOptInAt" TIMESTAMP(3),
    "lastLoginAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "User_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "LifeGoal" ADD COLUMN "userId" TEXT;

-- AlterTable
ALTER TABLE "JarvisTask" ADD COLUMN "userId" TEXT;

-- AlterTable
ALTER TABLE "JarvisSettings" ADD COLUMN "userId" TEXT;

-- AlterTable
ALTER TABLE "ResumeDocument" ADD COLUMN "userId" TEXT;

-- AlterTable
ALTER TABLE "PersonaRule" ADD COLUMN "userId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "User_email_key" ON "User"("email");

-- CreateIndex
CREATE UNIQUE INDEX "User_googleSub_key" ON "User"("googleSub");

-- CreateIndex
CREATE INDEX "User_role_status_idx" ON "User"("role", "status");

-- CreateIndex
CREATE INDEX "LifeGoal_userId_idx" ON "LifeGoal"("userId");

-- CreateIndex
CREATE INDEX "JarvisTask_userId_idx" ON "JarvisTask"("userId");

-- CreateIndex
CREATE UNIQUE INDEX "JarvisSettings_userId_key" ON "JarvisSettings"("userId");

-- CreateIndex
CREATE INDEX "JarvisSettings_userId_idx" ON "JarvisSettings"("userId");

-- CreateIndex
CREATE INDEX "ResumeDocument_userId_idx" ON "ResumeDocument"("userId");

-- CreateIndex
CREATE INDEX "PersonaRule_userId_idx" ON "PersonaRule"("userId");

-- AddForeignKey
ALTER TABLE "LifeGoal" ADD CONSTRAINT "LifeGoal_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JarvisTask" ADD CONSTRAINT "JarvisTask_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "JarvisSettings" ADD CONSTRAINT "JarvisSettings_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "ResumeDocument" ADD CONSTRAINT "ResumeDocument_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "PersonaRule" ADD CONSTRAINT "PersonaRule_userId_fkey" FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;
