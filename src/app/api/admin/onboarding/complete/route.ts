/**
 * @file route.ts
 * @description Atomically commits onboarding profile (JarvisSettings, PersonaRule,
 *              LifeGoal, ScheduleWindow), updates User.onboardingCompletedAt,
 *              re-signs portfolio_admin_session JWT, and dispatches self_trainer.
 */

import { after, NextResponse, type NextRequest } from "next/server";
import { getPrisma } from "@/server/db/prisma";
import {
  createSessionToken,
  requireAdminSession,
  SESSION_COOKIE,
} from "@/server/auth/session";
import { dispatchJarvisJob } from "@/server/jarvis/jobs/execution-router";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

export async function POST(request: NextRequest) {
  let session;
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    preferredAddress?: string;
    personaRules?: string[];
    initialGoals?: Array<{ title: string; kind?: string; horizon?: string }>;
    scheduleWindows?: Array<{
      title: string;
      startHour: number;
      endHour: number;
      daysOfWeek?: number[];
    }>;
    history?: Array<{ question: string; answer: string }>;
  };

  const prisma = getPrisma();
  const userId = session.userId ?? session.sub;
  const preferredAddress =
    typeof body.preferredAddress === "string" && body.preferredAddress.trim()
      ? body.preferredAddress.trim()
      : session.name.split(" ")[0] || "Boss";

  const personaRules = Array.isArray(body.personaRules)
    ? body.personaRules.map((r) => r.trim()).filter(Boolean)
    : [];

  const initialGoals = Array.isArray(body.initialGoals)
    ? body.initialGoals.filter(
        (g) => g && typeof g.title === "string" && g.title.trim(),
      )
    : [];

  const scheduleWindows = Array.isArray(body.scheduleWindows)
    ? body.scheduleWindows.filter(
        (w) =>
          w &&
          typeof w.title === "string" &&
          typeof w.startHour === "number" &&
          typeof w.endHour === "number",
      )
    : [];

  const now = new Date();

  const updatedUser = await prisma.$transaction(async (tx) => {
    await tx.jarvisSettings.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        preferredAddress,
        userId,
      },
      update: {
        preferredAddress,
        userId,
      },
    });

    if (personaRules.length > 0) {
      await tx.personaRule.createMany({
        data: personaRules.map((ruleText) => ({
          ruleText,
          scope: "global",
          isActive: true,
          userId,
        })),
      });
    }

    if (initialGoals.length > 0) {
      await tx.lifeGoal.createMany({
        data: initialGoals.map((g) => ({
          title: g.title.trim(),
          kind: g.kind || "career",
          horizon: g.horizon || "short",
          status: "active",
          userId,
        })),
      });
    }

    if (scheduleWindows.length > 0) {
      const weekdayNames = ["sun", "mon", "tue", "wed", "thu", "fri", "sat"];
      for (const win of scheduleWindows) {
        const startHour = Math.max(0, Math.min(23, Math.round(win.startHour)));
        const endHour = Math.max(
          startHour + 1,
          Math.min(23, Math.round(win.endHour)),
        );
        const startTime = `${String(startHour).padStart(2, "0")}:00`;
        const endTime = `${String(endHour).padStart(2, "0")}:00`;
        const weekdays = (win.daysOfWeek ?? [1, 2, 3, 4, 5])
          .map((d) => weekdayNames[d])
          .filter((d): d is string => Boolean(d));
        await tx.scheduleWindow.upsert({
          where: { name: win.title.trim() },
          create: {
            name: win.title.trim(),
            kind: "deep_work",
            weekdays:
              weekdays.length > 0
                ? weekdays
                : ["mon", "tue", "wed", "thu", "fri"],
            startTime,
            endTime,
            isActive: true,
          },
          update: {
            weekdays:
              weekdays.length > 0
                ? weekdays
                : ["mon", "tue", "wed", "thu", "fri"],
            startTime,
            endTime,
            isActive: true,
          },
        });
      }
    }

    return tx.user.update({
      where: { id: userId },
      data: {
        onboardingStep: 3,
        onboardingCompletedAt: now,
        onboardingAnswersJson: body.history ?? [],
      },
    });
  });

  const newSessionToken = await createSessionToken({
    sub: updatedUser.id,
    userId: updatedUser.id,
    email: updatedUser.email,
    name: updatedUser.name ?? updatedUser.email,
    role: updatedUser.role as "owner" | "member" | "waitlist",
    onboardingComplete: true,
  });

  after(async () => {
    await dispatchJarvisJob("self_trainer", {}).catch(() => {});
  });

  const response = NextResponse.json({
    ok: true,
    redirectTo: "/admin/chat?welcome=1",
  });

  response.cookies.set(SESSION_COOKIE, newSessionToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: SESSION_MAX_AGE_SECONDS,
  });

  return response;
}
