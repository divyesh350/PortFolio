/**
 * @file route.ts
 * @description Adaptive AI personality & operating calibration endpoint for
 *              Step 2 of the JARVIS onboarding wizard.
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { NextResponse, type NextRequest } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import { createRoutedChatModel } from "@/server/jarvis/router/model-factory";

export interface OnboardingTurn {
  question: string;
  answer: string;
}

export interface OnboardingProfileDraft {
  preferredAddress: string;
  personaRules: string[];
  initialGoals: Array<{ title: string; kind: string; horizon: string }>;
  scheduleWindows: Array<{
    title: string;
    startHour: number;
    endHour: number;
    daysOfWeek: number[];
  }>;
}

const CORE_QUESTIONS = [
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
];

export async function POST(request: NextRequest) {
  try {
    await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = (await request.json().catch(() => ({}))) as {
    turnIndex?: number;
    history?: OnboardingTurn[];
    resumeSummary?: string;
  };

  const turnIndex = Math.max(0, Number(body.turnIndex ?? 0));
  const history = Array.isArray(body.history) ? body.history : [];
  const resumeSummary =
    typeof body.resumeSummary === "string"
      ? body.resumeSummary.slice(0, 1500)
      : "";

  const isComplete = turnIndex >= CORE_QUESTIONS.length;

  try {
    const { model } = await createRoutedChatModel("planner", {
      agentName: "OnboardingInterviewAgent",
      maxTokens: 700,
    });

    const systemPrompt = [
      "You are JARVIS conducting a crisp, high-signal onboarding calibration.",
      "Given the user's Q&A history and optional resume summary, output ONLY valid JSON:",
      "{",
      '  "nextQuestion": string | null,',
      '  "quickReplies": string[],',
      '  "done": boolean,',
      '  "profileDraft": {',
      '    "preferredAddress": string,',
      '    "personaRules": string[],',
      '    "initialGoals": [{ "title": string, "kind": "career" | "engineering" | "financial" | "personal", "horizon": "short" }],',
      '    "scheduleWindows": [{ "title": string, "startHour": number, "endHour": number, "daysOfWeek": number[] }]',
      "  }",
      "}",
      `Current turnIndex: ${turnIndex}. Total core questions: ${CORE_QUESTIONS.length}.`,
      isComplete
        ? "Set done=true and nextQuestion=null."
        : `Ask a tailored version of core question #${turnIndex + 1}: "${CORE_QUESTIONS[turnIndex]?.question ?? ""}"`,
    ].join("\n");

    const userPrompt = JSON.stringify({
      resumeSummary: resumeSummary || null,
      history,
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
        profileDraft?: OnboardingProfileDraft;
      };
      return NextResponse.json({
        nextQuestion: isComplete
          ? null
          : (parsed.nextQuestion ??
            CORE_QUESTIONS[turnIndex]?.question ??
            null),
        quickReplies: isComplete
          ? []
          : (parsed.quickReplies ?? CORE_QUESTIONS[turnIndex]?.chips ?? []),
        done: Boolean(parsed.done ?? isComplete),
        profileDraft: parsed.profileDraft ?? {
          preferredAddress: "Boss",
          personaRules: [],
          initialGoals: [],
          scheduleWindows: [],
        },
      });
    }
  } catch {
    // Deterministic fallback when LLM quota is unavailable
  }

  return NextResponse.json({
    nextQuestion: isComplete
      ? null
      : (CORE_QUESTIONS[turnIndex]?.question ?? null),
    quickReplies: isComplete ? [] : (CORE_QUESTIONS[turnIndex]?.chips ?? []),
    done: isComplete,
    profileDraft: {
      preferredAddress: "Boss",
      personaRules: history
        .map((h) => h.answer.trim())
        .filter(Boolean)
        .slice(0, 5),
      initialGoals: [],
      scheduleWindows: [
        {
          title: "Core Deep Work",
          startHour: 9,
          endHour: 18,
          daysOfWeek: [1, 2, 3, 4, 5],
        },
      ],
    },
  });
}
