/**
 * @file onboarding-service.ts
 * @description Server logic for AI-guided JARVIS onboarding: adaptive interview
 *              extraction, deterministic fallback parser, and atomic profile commit.
 *
 * @responsibilities
 * - Provide core interview questions and deterministic structured extraction.
 * - Run adaptive LLM onboarding interview via gemini-4-hydrogen -> openai/gpt-oss-120b.
 * - Atomically persist JarvisSettings, PersonaRule, LifeGoal, ScheduleWindow, and
 *   User.onboardingCompletedAt, refresh session cookie, and dispatch self_trainer.
 *
 * @dependencies
 * - @langchain/core/messages
 * - @/server/auth/session
 * - @/server/auth/user-service
 * - @/server/jarvis/hot-cache
 * - @/server/jarvis/jobs/execution-router
 * - @/server/jarvis/router/model-factory
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { revalidatePath } from "next/cache";
import { after, NextResponse } from "next/server";
import {
  ASSISTANT_NAME_PRESETS,
  DEFAULT_ASSISTANT_NAME,
  formatAssistantIdentityDirective,
  interpolateAssistantName,
  resolveAssistantName,
  sanitizeAssistantName,
  validateAssistantNameInput,
} from "@/lib/assistant-name";
import { getPrisma } from "@/server/db/prisma";
import {
  createSessionToken,
  SESSION_COOKIE,
  SESSION_MAX_AGE_SECONDS,
  type AdminSessionPayload,
} from "@/server/auth/session";
import {
  isSaasModeEnabled,
  resolveOrEnsureSessionUser,
  type UserServicePrismaClient,
} from "@/server/auth/user-service";
import {
  invalidateProfileHotCache,
  invalidateRulesHotCache,
  invalidateSettingsHotCache,
} from "@/server/jarvis/hot-cache";
import { dispatchJarvisJob } from "@/server/jarvis/jobs/execution-router";
import { createRoutedChatModel } from "@/server/jarvis/router/model-factory";
import { clearJarvisSettingsCache } from "@/server/jarvis/voice-settings-repository";

export interface OnboardingTurn {
  question: string;
  answer: string;
}

export interface OnboardingGoalDraft {
  title: string;
  kind: string;
  horizon: string;
}

export interface OnboardingScheduleDraft {
  title: string;
  kind?: string;
  startHour: number;
  endHour: number;
  daysOfWeek: number[];
  voiceBriefing?: boolean;
}

export interface OnboardingProfileDraft {
  assistantName?: string;
  preferredAddress: string;
  personaRules: string[];
  initialGoals: OnboardingGoalDraft[];
  scheduleWindows: OnboardingScheduleDraft[];
}

export interface OnboardingCompletePayload {
  assistantName?: string;
  preferredAddress?: string;
  personaRules?: string[];
  initialGoals?: Array<{ title: string; kind?: string; horizon?: string }>;
  scheduleWindows?: Array<{
    title: string;
    kind?: string;
    startHour: number;
    endHour: number;
    daysOfWeek?: number[];
    voiceBriefing?: boolean;
  }>;
  history?: Array<{ question: string; answer: string }>;
}

export interface OnboardingInterviewDeps {
  prisma?: UserServicePrismaClient;
  skipHotCache?: boolean;
  invalidateHotCacheFn?: () => Promise<void>;
}

export interface OnboardingCompleteDeps {
  prisma?: UserServicePrismaClient;
  scheduleAfter?: (fn: () => Promise<void>) => void;
  dispatchJobFn?: typeof dispatchJarvisJob;
  skipHotCache?: boolean;
}

export function isAssistantNameInterviewQuestion(question: string): boolean {
  return /name\s+would\s+you\s+like\s+to\s+give\s+me|assistant['’]?s?\s+(?:display\s+)?name/i.test(
    question,
  );
}

export const CORE_QUESTIONS = [
  {
    question: "What name would you like to give me?",
    chips: [...ASSISTANT_NAME_PRESETS],
  },
  {
    question:
      "What should I call you, and how should I deliver answers? (e.g., ultra-concise bullet points, direct technical feedback, or detailed step-by-step walkthroughs)",
    chips: [
      "Call me Boss, ultra-concise bullets",
      "Use my first name, direct technical feedback",
      "Detailed step-by-step walkthroughs",
    ],
  },
  {
    question:
      "Looking at your background, what is your #1 career, engineering, or financial goal over the next 90 days?",
    chips: [
      "Ship a flagship AI product",
      "Land a senior full-stack/AI role",
      "Grow freelance/consulting revenue",
    ],
  },
  {
    question:
      "What hours do you usually start and wrap up work, and would you like a morning briefing or evening review?",
    chips: [
      "9 AM - 6 PM with morning briefing",
      "10 AM - 7 PM with evening review",
      "Flexible hours, both briefings",
    ],
  },
  {
    question:
      "When tasks or goals stall for a few days, should I proactively nudge you or wait until you ask?",
    chips: [
      "Proactively nudge me after 2 days",
      "Gentle weekly summary only",
      "Wait until I ask",
    ],
  },
  {
    question:
      "Are there any habits, phrasing, or actions you dislike in an AI assistant that I should strictly avoid?",
    chips: [
      "No fluff or corporate disclaimers",
      "Never send emails without my approval",
      "Avoid repeating my own prompt back to me",
    ],
  },
] as const;

const MAX_TOTAL_QUESTIONS = 8;
const WEEKDAY_NAMES = [
  "sun",
  "mon",
  "tue",
  "wed",
  "thu",
  "fri",
  "sat",
] as const;

function dedupeStrings(items: string[]): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of items) {
    const clean = item.trim();
    if (!clean) continue;
    const key = clean.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(clean);
  }
  return out;
}

function dedupeGoals(items: OnboardingGoalDraft[]): OnboardingGoalDraft[] {
  const seen = new Set<string>();
  const out: OnboardingGoalDraft[] = [];
  for (const g of items) {
    const title = g?.title?.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      kind: g.kind?.trim() || "career",
      horizon: g.horizon?.trim() || "short",
    });
  }
  return out;
}

function dedupeSchedules(
  items: OnboardingScheduleDraft[],
): OnboardingScheduleDraft[] {
  const seen = new Set<string>();
  const out: OnboardingScheduleDraft[] = [];
  for (const s of items) {
    const title = s?.title?.trim();
    if (!title) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({
      title,
      kind: s.kind?.trim() || "deep_work",
      startHour: Number.isFinite(s.startHour)
        ? Math.max(0, Math.min(23, Math.round(s.startHour)))
        : 9,
      endHour: Number.isFinite(s.endHour)
        ? Math.max(0, Math.min(23, Math.round(s.endHour)))
        : 18,
      daysOfWeek:
        Array.isArray(s.daysOfWeek) && s.daysOfWeek.length > 0
          ? s.daysOfWeek.filter((d) => Number.isInteger(d) && d >= 0 && d <= 6)
          : [1, 2, 3, 4, 5],
      ...(typeof s.voiceBriefing === "boolean"
        ? { voiceBriefing: s.voiceBriefing }
        : {}),
    });
  }
  return out;
}

function extractPreferredAddress(
  q1Answer: string,
  fallbackName: string,
): string {
  const callMeMatch = q1Answer.match(
    /\b(?:call me|address me as)\s+([a-zA-Z0-9_-]{2,24})/i,
  );
  if (callMeMatch?.[1]) {
    return callMeMatch[1];
  }
  if (/use my first name/i.test(q1Answer)) {
    return fallbackName;
  }
  return fallbackName;
}

function parseHourToken(hourRaw: string, meridiemRaw?: string): number {
  const num = Number(hourRaw);
  if (!Number.isFinite(num)) return 9;
  const meridiem = meridiemRaw?.toLowerCase() ?? "";
  if (meridiem === "pm" && num < 12) return num + 12;
  if (meridiem === "am" && num === 12) return 0;
  return Math.max(0, Math.min(23, num));
}

export function buildDeterministicOnboardingDraft(
  history: OnboardingTurn[],
  fallbackName: string,
  base?: Partial<OnboardingProfileDraft>,
): OnboardingProfileDraft {
  let assistantName = resolveAssistantName(base?.assistantName);
  let preferredAddress = base?.preferredAddress?.trim() || fallbackName;
  const rules: string[] = [...(base?.personaRules ?? [])];
  const goals: OnboardingGoalDraft[] = [...(base?.initialGoals ?? [])];
  const schedules: OnboardingScheduleDraft[] = [
    ...(base?.scheduleWindows ?? []),
  ];

  const hasAssistantNameTurn =
    history.length > 0 &&
    isAssistantNameInterviewQuestion(history[0]?.question ?? "");

  history.forEach((turn, idx) => {
    const ans = turn.answer.trim();
    if (!ans) return;

    if (idx === 0 && hasAssistantNameTurn) {
      const cleanedName = sanitizeAssistantName(ans);
      if (cleanedName) {
        assistantName = cleanedName;
      }
      return;
    }

    const offsetIdx = hasAssistantNameTurn ? idx - 1 : idx;

    if (offsetIdx === 0) {
      preferredAddress = extractPreferredAddress(ans, preferredAddress);
      const styleNote = ans
        .replace(/\b(?:call me|address me as)\s+[a-zA-Z0-9_-]+[:,.\s]*/i, "")
        .trim();
      if (styleNote) {
        rules.push(`Delivery style: ${styleNote}`);
      }
      return;
    }

    if (offsetIdx === 1) {
      const lower = ans.toLowerCase();
      const kind = /revenue|salary|ctc|loan|money|income|financial/.test(lower)
        ? "financial"
        : /engineer|ship|build|system|code|architecture|ai/.test(lower)
          ? "engineering"
          : "career";
      goals.push({
        title: ans.slice(0, 120),
        kind,
        horizon: "short",
      });
      return;
    }

    if (offsetIdx === 2) {
      const rangeMatch = ans.match(
        /(\d{1,2})\s*(am|pm)?\s*[-–to]+\s*(\d{1,2})\s*(am|pm)?/i,
      );
      if (rangeMatch?.[1] && rangeMatch?.[3]) {
        const startHour = parseHourToken(rangeMatch[1], rangeMatch[2]);
        const endHour = parseHourToken(rangeMatch[3], rangeMatch[4]);
        schedules.push({
          title: "Core Deep Work",
          kind: "deep_work",
          startHour,
          endHour: endHour > startHour ? endHour : Math.min(23, startHour + 8),
          daysOfWeek: [1, 2, 3, 4, 5],
        });
      }
      if (/morning|both/i.test(ans)) {
        schedules.push({
          title: "Morning Briefing",
          kind: "briefing",
          startHour: 8,
          endHour: 9,
          daysOfWeek: [1, 2, 3, 4, 5, 6, 0],
          voiceBriefing: true,
        });
      }
      if (/evening|both/i.test(ans)) {
        schedules.push({
          title: "Evening Review",
          kind: "briefing",
          startHour: 20,
          endHour: 21,
          daysOfWeek: [1, 2, 3, 4, 5, 6, 0],
          voiceBriefing: true,
        });
      }
      return;
    }

    if (offsetIdx === 3) {
      rules.push(`Proactivity preference: ${ans}`);
      return;
    }

    if (offsetIdx >= 4) {
      rules.push(`Boundary: ${ans}`);
    }
  });

  if (schedules.length === 0) {
    schedules.push({
      title: "Core Deep Work",
      kind: "deep_work",
      startHour: 9,
      endHour: 18,
      daysOfWeek: [1, 2, 3, 4, 5],
    });
  }

  return {
    assistantName,
    preferredAddress: preferredAddress || fallbackName,
    personaRules: dedupeStrings(rules),
    initialGoals: dedupeGoals(goals),
    scheduleWindows: dedupeSchedules(schedules),
  };
}

export function mergeOnboardingDrafts(
  base: OnboardingProfileDraft,
  patch: Partial<OnboardingProfileDraft> | undefined,
): OnboardingProfileDraft {
  if (!patch) return base;
  return {
    assistantName:
      sanitizeAssistantName(patch.assistantName) ||
      base.assistantName ||
      DEFAULT_ASSISTANT_NAME,
    preferredAddress: patch.preferredAddress?.trim() || base.preferredAddress,
    personaRules: dedupeStrings([
      ...base.personaRules,
      ...(Array.isArray(patch.personaRules) ? patch.personaRules : []),
    ]),
    initialGoals: dedupeGoals([
      ...base.initialGoals,
      ...(Array.isArray(patch.initialGoals) ? patch.initialGoals : []),
    ]),
    scheduleWindows: dedupeSchedules([
      ...(Array.isArray(patch.scheduleWindows) &&
      patch.scheduleWindows.length > 0
        ? patch.scheduleWindows
        : base.scheduleWindows),
    ]),
  };
}

async function persistAssistantNameForOnboardingSession(
  session: AdminSessionPayload,
  assistantName: string,
  deps?: OnboardingInterviewDeps,
): Promise<void> {
  const prisma = deps?.prisma ?? getPrisma();
  const baseUser = await resolveOrEnsureSessionUser(session, prisma);
  const useSingletonDefaultSettings =
    baseUser.role === "owner" || !isSaasModeEnabled();

  if (useSingletonDefaultSettings) {
    await prisma.jarvisSettings.upsert({
      where: { id: "default" },
      create: {
        id: "default",
        assistantName,
        userId: baseUser.id,
      },
      update: {
        assistantName,
        userId: baseUser.id,
      },
    });
  } else {
    await prisma.jarvisSettings.upsert({
      where: { userId: baseUser.id },
      create: {
        id: baseUser.id,
        assistantName,
        userId: baseUser.id,
      },
      update: {
        assistantName,
      },
    });
  }

  clearJarvisSettingsCache();
  if (!deps?.skipHotCache) {
    if (deps?.invalidateHotCacheFn) {
      await deps.invalidateHotCacheFn().catch(() => {});
    } else {
      await invalidateSettingsHotCache().catch(() => {});
    }
  }
  try {
    revalidatePath("/admin", "layout");
  } catch {
    // No-op when invoked outside Next.js request context (e.g. unit tests)
  }
}

export async function runOnboardingInterviewTurn(
  session: AdminSessionPayload,
  body: {
    turnIndex?: number;
    history?: OnboardingTurn[];
    resumeSummary?: string;
    currentDraft?: Partial<OnboardingProfileDraft>;
    assistantName?: string;
  },
  deps?: OnboardingInterviewDeps,
) {
  const turnIndex = Math.max(0, Number(body.turnIndex ?? 0));
  const history = Array.isArray(body.history) ? body.history : [];
  const resumeSummary =
    typeof body.resumeSummary === "string"
      ? body.resumeSummary.slice(0, 2000)
      : "";
  const firstName =
    session.name.split(" ")[0] || session.email.split("@")[0] || "Boss";

  const latestTurn = history.length > 0 ? history[history.length - 1] : null;
  const submittedAssistantNameTurn =
    body.assistantName !== undefined ||
    (turnIndex === 1 &&
      Boolean(latestTurn) &&
      (isAssistantNameInterviewQuestion(latestTurn?.question ?? "") ||
        history.length === 1));

  let persistedAssistantName: string | undefined;
  if (submittedAssistantNameTurn) {
    const rawCandidate =
      body.assistantName !== undefined
        ? body.assistantName
        : (latestTurn?.answer ?? "");
    const validation = validateAssistantNameInput(rawCandidate);
    if (!validation.ok) {
      return {
        httpStatus: 400 as const,
        error: validation.error,
      };
    }
    persistedAssistantName = validation.value;
    await persistAssistantNameForOnboardingSession(
      session,
      persistedAssistantName,
      deps,
    );
  }

  const deterministicDraft = buildDeterministicOnboardingDraft(
    history,
    firstName,
    {
      ...body.currentDraft,
      ...(persistedAssistantName
        ? { assistantName: persistedAssistantName }
        : {}),
    },
  );
  const activeAssistantName = resolveAssistantName(
    deterministicDraft.assistantName,
  );

  const reachedCoreEnd = turnIndex >= CORE_QUESTIONS.length;
  const reachedHardCap = turnIndex >= MAX_TOTAL_QUESTIONS;

  if (reachedHardCap) {
    return {
      assistantName: activeAssistantName,
      nextQuestion: null,
      quickReplies: [],
      done: true,
      profileDraft: deterministicDraft,
    };
  }

  try {
    const { model } = await createRoutedChatModel("research", {
      agentName: "OnboardingInterviewAgent",
      maxTokens: 900,
      thinkingLevelOverride: "low",
    });

    const systemPrompt = interpolateAssistantName(
      [
        formatAssistantIdentityDirective(activeAssistantName),
        "You are {{ASSISTANT_NAME}} conducting a crisp, high-signal onboarding calibration (6 core + up to 2 dynamic follow-ups).",
        "Given the user's Q&A history, current profileDraft, and optional resume summary, output ONLY valid JSON:",
        "{",
        '  "nextQuestion": string | null,',
        '  "quickReplies": string[],',
        '  "done": boolean,',
        '  "profileDraft": {',
        '    "assistantName": string,',
        '    "preferredAddress": string,',
        '    "personaRules": string[],',
        '    "initialGoals": [{ "title": string, "kind": "career" | "engineering" | "financial" | "personal", "horizon": "short" }],',
        '    "scheduleWindows": [{ "title": string, "kind": "deep_work" | "briefing" | "custom", "startHour": number, "endHour": number, "daysOfWeek": number[], "voiceBriefing": boolean }]',
        "  }",
        "}",
        `Current turnIndex: ${turnIndex} (of ${CORE_QUESTIONS.length} core questions, max ${MAX_TOTAL_QUESTIONS} total).`,
        reachedCoreEnd
          ? "All 6 core questions were asked. If any answer was ambiguous (missing concrete 90-day goal, work hours/briefing cadence, or clear rules), ask ONE focused dynamic follow-up and set done=false. Otherwise set done=true and nextQuestion=null."
          : `Ask a tailored version of core question #${turnIndex + 1}: "${CORE_QUESTIONS[turnIndex]?.question ?? ""}". Tailor it to the user's resume stack/role if resumeSummary is provided. Set done=false.`,
        "Do NOT store assistant display name (Q1) in personaRules.",
        "Provide 3-4 concise quickReplies when done=false. Preserve and refine previously extracted assistantName, personaRules, initialGoals, and scheduleWindows in profileDraft.",
      ].join("\n"),
      activeAssistantName,
    );

    const userPrompt = JSON.stringify({
      firstName,
      assistantName: activeAssistantName,
      resumeSummary: resumeSummary || null,
      history,
      currentDraft: deterministicDraft,
    });

    const response = await model.invoke([
      new SystemMessage(systemPrompt),
      new HumanMessage(userPrompt),
    ]);

    const rawText =
      typeof response.content === "string"
        ? response.content
        : JSON.stringify(response.content);

    const jsonMatch = rawText.match(/\{[\s\S]*\}/);
    if (jsonMatch) {
      const parsed = JSON.parse(jsonMatch[0]) as {
        nextQuestion?: string | null;
        quickReplies?: string[];
        done?: boolean;
        profileDraft?: Partial<OnboardingProfileDraft>;
      };

      const shouldFinish = reachedCoreEnd
        ? Boolean(parsed.done ?? true)
        : false;
      const mergedDraft = mergeOnboardingDrafts(deterministicDraft, {
        ...parsed.profileDraft,
        assistantName: activeAssistantName,
      });

      return {
        assistantName: activeAssistantName,
        nextQuestion: shouldFinish
          ? null
          : parsed.nextQuestion?.trim() ||
            CORE_QUESTIONS[turnIndex]?.question ||
            null,
        quickReplies: shouldFinish
          ? []
          : Array.isArray(parsed.quickReplies) && parsed.quickReplies.length > 0
            ? parsed.quickReplies.slice(0, 4)
            : [...(CORE_QUESTIONS[turnIndex]?.chips ?? [])],
        done: shouldFinish,
        profileDraft: mergedDraft,
      };
    }
  } catch {
    // Deterministic fallback when LLM quota is unavailable
  }

  return {
    assistantName: activeAssistantName,
    nextQuestion: reachedCoreEnd
      ? null
      : (CORE_QUESTIONS[turnIndex]?.question ?? null),
    quickReplies: reachedCoreEnd
      ? []
      : [...(CORE_QUESTIONS[turnIndex]?.chips ?? [])],
    done: reachedCoreEnd,
    profileDraft: deterministicDraft,
  };
}

export async function completeOnboardingForSession(
  session: AdminSessionPayload,
  body: OnboardingCompletePayload,
  deps?: OnboardingCompleteDeps,
) {
  const prisma = deps?.prisma ?? getPrisma();

  const preferredAddress =
    typeof body.preferredAddress === "string" && body.preferredAddress.trim()
      ? body.preferredAddress.trim().slice(0, 40)
      : session.name.split(" ")[0] || "Boss";

  let explicitAssistantName: string | undefined;
  if (typeof body.assistantName === "string") {
    const validation = validateAssistantNameInput(body.assistantName);
    if (!validation.ok) {
      return NextResponse.json({ error: validation.error }, { status: 400 });
    }
    explicitAssistantName = validation.value;
  }

  const personaRules = Array.isArray(body.personaRules)
    ? body.personaRules.map((r) => String(r).trim()).filter(Boolean)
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
          w.title.trim() &&
          typeof w.startHour === "number" &&
          typeof w.endHour === "number",
      )
    : [];

  const now = new Date();
  const baseUser = await resolveOrEnsureSessionUser(session, prisma);
  const useSingletonDefaultSettings =
    baseUser.role === "owner" || !isSaasModeEnabled();

  const updatedUser = await prisma.$transaction(async (tx) => {
    if (useSingletonDefaultSettings) {
      await tx.jarvisSettings.upsert({
        where: { id: "default" },
        create: {
          id: "default",
          assistantName: explicitAssistantName ?? DEFAULT_ASSISTANT_NAME,
          preferredAddress,
          userId: baseUser.id,
        },
        update: {
          preferredAddress,
          userId: baseUser.id,
          ...(explicitAssistantName
            ? { assistantName: explicitAssistantName }
            : {}),
        },
      });
    } else {
      await tx.jarvisSettings.upsert({
        where: { userId: baseUser.id },
        create: {
          id: baseUser.id,
          assistantName: explicitAssistantName ?? DEFAULT_ASSISTANT_NAME,
          preferredAddress,
          userId: baseUser.id,
        },
        update: {
          preferredAddress,
          ...(explicitAssistantName
            ? { assistantName: explicitAssistantName }
            : {}),
        },
      });
    }

    if (personaRules.length > 0) {
      const existingRules = await tx.personaRule.findMany({
        where: { userId: baseUser.id, isActive: true },
        select: { ruleText: true },
      });
      const existingRuleSet = new Set(
        existingRules.map((r) => r.ruleText.trim().toLowerCase()),
      );
      const freshRules = personaRules.filter((ruleText) => {
        const key = ruleText.toLowerCase();
        if (existingRuleSet.has(key)) return false;
        existingRuleSet.add(key);
        return true;
      });
      if (freshRules.length > 0) {
        await tx.personaRule.createMany({
          data: freshRules.map((ruleText) => ({
            ruleText,
            scope: "global",
            isActive: true,
            userId: baseUser.id,
          })),
        });
      }
    }

    if (initialGoals.length > 0) {
      const existingGoals = await tx.lifeGoal.findMany({
        where: { userId: baseUser.id, status: "active" },
        select: { title: true },
      });
      const existingGoalSet = new Set(
        existingGoals.map((g) => g.title.trim().toLowerCase()),
      );
      const freshGoals = initialGoals.filter((g) => {
        const key = g.title.trim().toLowerCase();
        if (existingGoalSet.has(key)) return false;
        existingGoalSet.add(key);
        return true;
      });
      if (freshGoals.length > 0) {
        await tx.lifeGoal.createMany({
          data: freshGoals.map((g) => ({
            title: g.title.trim(),
            kind: g.kind?.trim() || "career",
            horizon: g.horizon?.trim() || "short",
            status: "active",
            userId: baseUser.id,
          })),
        });
      }
    }

    if (scheduleWindows.length > 0) {
      for (const win of scheduleWindows) {
        const startHour = Math.max(0, Math.min(23, Math.round(win.startHour)));
        const clampedEnd = Math.max(0, Math.min(23, Math.round(win.endHour)));
        const startTime = `${String(startHour).padStart(2, "0")}:00`;
        const endTime =
          clampedEnd > startHour
            ? `${String(clampedEnd).padStart(2, "0")}:00`
            : null;
        const weekdays = (win.daysOfWeek ?? [1, 2, 3, 4, 5])
          .map((d) => WEEKDAY_NAMES[d])
          .filter((d): d is (typeof WEEKDAY_NAMES)[number] => Boolean(d));
        const normalizedWeekdays =
          weekdays.length > 0 ? weekdays : ["mon", "tue", "wed", "thu", "fri"];
        const kind = win.kind?.trim() || "deep_work";

        await tx.scheduleWindow.upsert({
          where: {
            tenantId_name: { tenantId: "default", name: win.title.trim() },
          },
          create: {
            name: win.title.trim(),
            kind,
            weekdays: normalizedWeekdays,
            startTime,
            endTime,
            voiceBriefing: Boolean(win.voiceBriefing),
            isActive: true,
          },
          update: {
            kind,
            weekdays: normalizedWeekdays,
            startTime,
            endTime,
            voiceBriefing: Boolean(win.voiceBriefing),
            isActive: true,
          },
        });
      }
    }

    return tx.user.update({
      where: { id: baseUser.id },
      data: {
        onboardingStep: 3,
        onboardingCompletedAt: now,
        onboardingAnswersJson: body.history ?? [],
      },
    });
  });

  clearJarvisSettingsCache();
  try {
    revalidatePath("/admin", "layout");
  } catch {
    // No-op outside Next.js request context
  }
  if (!deps?.skipHotCache) {
    await Promise.all([
      invalidateSettingsHotCache().catch(() => {}),
      invalidateProfileHotCache().catch(() => {}),
      invalidateRulesHotCache().catch(() => {}),
    ]);
  }

  const newSessionToken = await createSessionToken({
    sub: updatedUser.id,
    userId: updatedUser.id,
    email: updatedUser.email,
    name: updatedUser.name ?? updatedUser.email,
    role: updatedUser.role as "owner" | "member" | "waitlist",
    status: updatedUser.status as "active" | "waitlist" | "suspended",
    onboardingComplete: true,
  });

  const dispatchFn = deps?.dispatchJobFn ?? dispatchJarvisJob;
  const schedule = deps?.scheduleAfter ?? ((fn) => after(fn));
  schedule(async () => {
    await dispatchFn("self_trainer", {
      forceRun: true,
      triggerSource: "manual",
    }).catch(() => {});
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
