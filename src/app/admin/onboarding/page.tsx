/**
 * @file page.tsx
 * @description 3-step AI-guided onboarding wizard page for first-time authorized users
 *              (and optional ?rerun=1 re-calibration from /admin/preferences), wrapping
 *              runtime session/searchParams reads in Suspense for Next.js 16 Cache Components.
 */

import { Suspense } from "react";
import { connection } from "next/server";
import { redirect } from "next/navigation";
import {
  OnboardingWizard,
  type OnboardingResumePreview,
} from "@/components/admin/OnboardingWizard";
import type { OnboardingProfileDraft } from "@/server/jarvis/onboarding/onboarding-service";
import { resolveAssistantName } from "@/lib/assistant-name";
import { normalizeOnboardingResumeExtract } from "@/lib/onboarding-resume";
import { getSessionForAppRender } from "@/server/auth/session";
import { resolveOrEnsureSessionUser } from "@/server/auth/user-service";
import { getPrisma } from "@/server/db/prisma";
import { getGoogleWorkspaceStatus } from "@/server/jarvis/google/google-auth";
import { resumeExtractSchema } from "@/server/jarvis/resume/resume-service";

interface AdminOnboardingPageProps {
  searchParams: Promise<{ rerun?: string }>;
}

async function AdminOnboardingContent({
  searchParams,
}: AdminOnboardingPageProps) {
  await connection();
  const params = await searchParams;
  const isRerun = params.rerun === "1";

  const session = await getSessionForAppRender();
  if (!session) {
    redirect("/admin/login");
  }

  if (session.onboardingComplete === true && !isRerun) {
    redirect("/admin/chat");
  }

  const prisma = getPrisma();
  const user = await resolveOrEnsureSessionUser(session, prisma).catch(
    () => null,
  );
  const firstName =
    (user?.name || session.name || session.email).split(" ")[0] ||
    session.email;

  const [googleStatus, latestResume, settings, existingRules, existingGoals] =
    await Promise.all([
      getGoogleWorkspaceStatus().catch(() => null),
      prisma.resumeDocument
        .findFirst({
          where: user
            ? user.role === "owner"
              ? { OR: [{ userId: user.id }, { userId: null }] }
              : { userId: user.id }
            : undefined,
          orderBy: [{ isActive: "desc" }, { version: "desc" }],
          select: {
            id: true,
            version: true,
            fileName: true,
            summaryText: true,
            parsedJson: true,
            isActive: true,
          },
        })
        .catch(() => null),
      prisma.jarvisSettings
        .findFirst({
          where:
            user && user.role !== "owner"
              ? { userId: user.id }
              : { id: "default" },
          select: { assistantName: true, preferredAddress: true },
        })
        .catch(() => null),
      user
        ? prisma.personaRule
            .findMany({
              where: { userId: user.id, isActive: true },
              orderBy: { createdAt: "asc" },
              take: 12,
              select: { ruleText: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
      user
        ? prisma.lifeGoal
            .findMany({
              where: { userId: user.id, status: "active" },
              orderBy: { createdAt: "asc" },
              take: 10,
              select: { title: true, kind: true, horizon: true },
            })
            .catch(() => [])
        : Promise.resolve([]),
    ]);

  let initialResume: OnboardingResumePreview | null = null;
  if (latestResume) {
    const parsed = resumeExtractSchema.safeParse(latestResume.parsedJson);
    const extracted = parsed.success
      ? {
          summary: parsed.data.summary,
          skills: parsed.data.skills.map((s) => ({
            name: s.name,
            category: s.category,
          })),
          experience: parsed.data.experience.map((e) => ({
            company: e.company,
            role: e.role,
            startDate: e.startDate,
            endDate: e.endDate,
          })),
          projects: parsed.data.projects.map((p) => ({
            title: p.title,
            tagline: p.tagline,
            techStack: p.techStack,
          })),
        }
      : normalizeOnboardingResumeExtract(
          latestResume.parsedJson,
          latestResume.summaryText,
        );

    initialResume = {
      id: latestResume.id,
      version: latestResume.version,
      fileName: latestResume.fileName,
      summaryText: latestResume.summaryText,
      isActive: latestResume.isActive,
      extracted,
    };
  }

  const initialStep = isRerun ? 1 : user?.onboardingStep === 2 ? 2 : 1;

  const initialDraft: Partial<OnboardingProfileDraft> = {
    assistantName: resolveAssistantName(settings?.assistantName),
    preferredAddress: settings?.preferredAddress?.trim() || firstName || "Boss",
    personaRules: existingRules.map((r) => r.ruleText),
    initialGoals: existingGoals.map((g) => ({
      title: g.title,
      kind: g.kind,
      horizon: g.horizon,
    })),
  };

  return (
    <OnboardingWizard
      firstName={firstName}
      email={session.email}
      initialStep={initialStep}
      workspaceConnected={Boolean(googleStatus?.connected)}
      initialResume={initialResume}
      initialDraft={initialDraft}
      isRerun={isRerun}
    />
  );
}

export default function AdminOnboardingPage({
  searchParams,
}: AdminOnboardingPageProps) {
  return (
    <div className="admin-command-deck min-h-svh bg-cd-bg px-4 py-8 text-cd-text sm:px-6 lg:py-10">
      <Suspense
        fallback={
          <div className="mx-auto w-full max-w-3xl font-mono text-xs text-cd-muted">
            Loading onboarding...
          </div>
        }
      >
        <AdminOnboardingContent searchParams={searchParams} />
      </Suspense>
    </div>
  );
}
