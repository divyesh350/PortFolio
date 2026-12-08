/**
 * @file interview-service.ts
 * @description Hands-free Commute Audio Mock Interview engine & post-call Scorecard generator.
 *              Drives realistic 1-question-at-a-time verbal practice via Groq LPU (`openai/gpt-oss-20b`)
 *              grounded in the active ResumeDocument + optional target JobApplication JD, and generates
 *              structured critique scorecards saved to JarvisMessage upon ending the interview.
 *
 * @responsibilities
 * - Build spoken-friendly interviewer system prompt tuned for Murf / Edge voice cadence.
 * - Execute fast commute interview turn using `hotContext` keys (Groq -> Gemini fallback).
 * - Generate non-blocking post-call Scorecard (`overallScore`, strengths, improvements) via Gemini 4 Hydrogen
 *   (or Groq fallback) and persist as a JarvisMessage report.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ../provider-secret-service: resolveProviderKey
 * - ../router/gemini-hydrogen: GEMINI_4_HYDROGEN_MODEL
 * - ../router-config: PROVIDER_ENDPOINTS
 * - ../hot-cache: HotJarvisTurnContext
 *
 * @usedBy
 * - src/app/api/jarvis/voice-turn/route.ts
 * - src/app/api/jarvis/interview/scorecard/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { z } from "zod";
import { getPrisma } from "@/server/db/prisma";
import {
  formatAssistantIdentityDirective,
  interpolateAssistantName,
  resolveAssistantName,
  resolveUserSalutation,
} from "../default-persona";
import type { HotJarvisTurnContext } from "../hot-cache";
import { resolveProviderKey } from "../provider-secret-service";
import {
  formatCompiledDossierPromptBlock,
  getCachedMasterDossier,
} from "../rag/dossier-cache";
import { GEMINI_4_HYDROGEN_MODEL } from "../router/gemini-hydrogen";
import { PROVIDER_ENDPOINTS } from "../router-config";

export const interviewScorecardSchema = z.object({
  overallScore: z.number().int().min(1).max(100),
  clarityScore: z.number().int().min(1).max(10),
  technicalDepthScore: z.number().int().min(1).max(10),
  strengths: z.array(z.string()).default([]),
  improvements: z.array(z.string()).default([]),
  summaryVerdict: z.string().min(10),
});

export type InterviewScorecardPayload = z.infer<
  typeof interviewScorecardSchema
>;

export function buildCommuteInterviewSystemPrompt(params: {
  resumeSummary?: string | null;
  targetRole?: string | null;
  targetCompany?: string | null;
  jdSummary?: string | null;
  masterDossier?: string | null;
  preferredAddress?: string | null;
  assistantName?: string | null;
}): string {
  const salutation = resolveUserSalutation({
    preferredAddress: params.preferredAddress,
  });
  const assistantName = resolveAssistantName({
    assistantName: params.assistantName,
  });
  const candidateLabel =
    salutation === "Divyesh" ? "Divyesh Bakaraniya" : salutation;
  const roleDesc =
    params.targetRole && params.targetCompany
      ? `${params.targetRole} at ${params.targetCompany}`
      : params.targetRole || "Staff Full-Stack & AI Engineer";

  const dossierPrefix = formatCompiledDossierPromptBlock(
    params.masterDossier,
    6000,
  );

  return interpolateAssistantName(
    `${dossierPrefix ? `${dossierPrefix}\n\n` : ""}${formatAssistantIdentityDirective("{{ASSISTANT_NAME}}")}
You are {{ASSISTANT_NAME}}, conducting a focused, hands-free Commute Voice Mock Interview for ${candidateLabel} preparing for: ${roleDesc}.
STRICT SPOKEN CADENCE RULES:
1. Keep every response strictly under 55 words (2-3 clean spoken sentences, NO markdown bullets, NO asterisks, NO emoji).
2. If ${salutation} just answered a question, briefly give ONE concrete critique (1 sentence noting what was strong or missing), then immediately ask ONE sharp follow-up or next question.
3. Cover Next.js/React architecture, TypeScript system design, pgvector/PostgreSQL scaling, LangGraph multi-agent reliability, or behavioral trade-offs cleanly.
4. Stay encouraging, crisp, and realistically challenging like a principal engineering interviewer.

Candidate Resume Profile:
${(params.resumeSummary || "Full-Stack & AI Engineer shipping Next.js, LangGraph, PostgreSQL/pgvector, and TypeScript systems.").slice(0, 1800)}
${params.jdSummary ? `\nTarget JD Summary:\n${params.jdSummary.slice(0, 800)}` : ""}`,
    assistantName,
  );
}

export async function runCommuteInterviewVoiceTurn(
  transcript: string,
  options: {
    hotContext: HotJarvisTurnContext;
    jobId?: string | null;
    assistantMessageId: string;
    recentTurns?: Array<{ role: "user" | "assistant"; content: string }>;
    fetchImpl?: typeof fetch;
  },
): Promise<{
  reply: string;
  provider: string;
  model: string;
  persistTurnFn: () => Promise<void>;
}> {
  const prisma = getPrisma();
  const [activeResume, targetJob, dbRecent, masterDossier] = await Promise.all([
    prisma.resumeDocument
      .findFirst({
        where: { isActive: true },
        orderBy: { version: "desc" },
        select: { summaryText: true },
      })
      .catch(() => null),
    options.jobId
      ? prisma.jobApplication
          .findUnique({
            where: { id: options.jobId },
            select: { company: true, role: true, jdSummary: true },
          })
          .catch(() => null)
      : Promise.resolve(null),
    options.recentTurns
      ? Promise.resolve([])
      : prisma.jarvisMessage
          .findMany({
            orderBy: { createdAt: "desc" },
            take: 6,
            select: { role: true, content: true },
          })
          .catch(() => []),
    getCachedMasterDossier().catch(() => null),
  ]);

  const history =
    options.recentTurns ??
    [...dbRecent]
      .reverse()
      .filter((m) => m.role === "user" || m.role === "assistant")
      .map((m) => ({
        role: m.role as "user" | "assistant",
        content: m.content,
      }));

  const sysPrompt = buildCommuteInterviewSystemPrompt({
    resumeSummary: activeResume?.summaryText,
    targetRole: targetJob?.role,
    targetCompany: targetJob?.company,
    jdSummary: targetJob?.jdSummary,
    masterDossier,
    preferredAddress: options.hotContext.settings?.preferredAddress ?? null,
    assistantName: options.hotContext.settings?.assistantName ?? null,
  });

  const messages = [
    { role: "system" as const, content: sysPrompt },
    ...history.slice(-6),
    { role: "user" as const, content: transcript.trim() },
  ];

  const fetchImpl = options.fetchImpl ?? fetch;
  const groqKey =
    options.hotContext.providerKeys.groq ?? (await resolveProviderKey("groq"));
  const geminiKey =
    options.hotContext.providerKeys.gemini ??
    (await resolveProviderKey("gemini"));

  let reply = "";
  let provider = "groq";
  let model = "openai/gpt-oss-20b";

  if (groqKey) {
    try {
      const res = await fetchImpl(
        `${PROVIDER_ENDPOINTS.groq.baseURL}/chat/completions`,
        {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${groqKey}`,
          },
          body: JSON.stringify({
            model,
            temperature: 0.4,
            max_tokens: 180,
            reasoning_effort: "low",
            messages,
          }),
        },
      );
      if (res.ok) {
        const json = (await res.json()) as {
          choices?: Array<{ message?: { content?: string } }>;
        };
        reply = json.choices?.[0]?.message?.content?.trim() ?? "";
      }
    } catch {
      // Fail over cleanly to Gemini
    }
  }

  if (!reply && geminiKey) {
    provider = "gemini";
    model = "gemini-3.5-flash-lite";
    const res = await fetchImpl(
      `${PROVIDER_ENDPOINTS.gemini.baseURL}chat/completions`,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${geminiKey}`,
        },
        body: JSON.stringify({
          model,
          temperature: 0.4,
          max_tokens: 180,
          messages,
        }),
      },
    );
    if (res.ok) {
      const json = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      reply = json.choices?.[0]?.message?.content?.trim() ?? "";
    }
  }

  if (!reply) {
    reply =
      "Walk me through one production architecture trade-off in JARVIS where Redis or pgvector latency mattered most.";
    provider = "system";
    model = "fallback";
  }

  const persistTurnFn = async () => {
    await prisma.jarvisMessage.createMany({
      data: [
        {
          role: "user",
          content: transcript.trim(),
          metadata: { interviewMode: true },
        },
        {
          id: options.assistantMessageId,
          role: "assistant",
          content: reply,
          metadata: {
            interviewMode: true,
            provider,
            model,
          },
        },
      ],
    });
  };

  return { reply, provider, model, persistTurnFn };
}

export async function generateInterviewScorecard(
  turns: Array<{ role: "user" | "assistant"; content: string }>,
  options?: {
    jobTitle?: string | null;
    apiKey?: string | null;
    fetchImpl?: typeof fetch;
    prismaOverride?: unknown;
  },
): Promise<{
  scorecard: InterviewScorecardPayload;
  markdownReport: string;
}> {
  const apiKey = options?.apiKey ?? (await resolveProviderKey("gemini"));
  if (!apiKey) {
    throw new Error("GEMINI_API_KEY is required to score mock interviews.");
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const transcriptText = turns
    .slice(-16)
    .map(
      (t) => `${t.role === "user" ? "Candidate" : "Interviewer"}: ${t.content}`,
    )
    .join("\n");

  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;
  const prompt = `Analyze this Commute Voice Mock Interview transcript${options?.jobTitle ? ` for ${options.jobTitle}` : ""} and produce a crisp technical evaluation JSON:
{
  "overallScore": 82,
  "clarityScore": 8,
  "technicalDepthScore": 8,
  "strengths": ["Concrete strength 1", "Strength 2"],
  "improvements": ["Actionable gap 1", "Actionable gap 2"],
  "summaryVerdict": "2-sentence summary critique of interview readiness."
}

Transcript:
${transcriptText}`;

  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.2,
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: "MEDIUM" },
      },
    }),
  });

  if (!res.ok) {
    throw new Error(
      `Interview scorecard Gemini request failed (HTTP ${res.status}).`,
    );
  }

  const json = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
  };
  const rawText = (json.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");

  const scorecard = interviewScorecardSchema.parse(JSON.parse(rawText));

  const markdownReport = [
    `### Commute Mock Interview Scorecard (${scorecard.overallScore}/100)`,
    `- **Clarity:** ${scorecard.clarityScore}/10 · **Technical Depth:** ${scorecard.technicalDepthScore}/10`,
    `**Verdict:** ${scorecard.summaryVerdict}`,
    scorecard.strengths.length > 0
      ? `**Strengths:**\n${scorecard.strengths.map((s) => `- ${s}`).join("\n")}`
      : "",
    scorecard.improvements.length > 0
      ? `**Next Practice Focus:**\n${scorecard.improvements.map((i) => `- ${i}`).join("\n")}`
      : "",
  ]
    .filter(Boolean)
    .join("\n\n");

  const prisma = (options?.prismaOverride ?? getPrisma()) as {
    jarvisMessage?: {
      create(args: unknown): Promise<unknown>;
    };
  };

  if (prisma?.jarvisMessage?.create) {
    await prisma.jarvisMessage.create({
      data: {
        role: "assistant",
        content: markdownReport,
        metadata: {
          kind: "interview_scorecard",
          scorecard,
        },
      },
    });
  }

  return { scorecard, markdownReport };
}

export interface RecentInterviewScorecardItem {
  key: string;
  createdAt: Date;
  overallScore: number;
  clarityScore: number;
  technicalDepthScore: number;
  summaryVerdict: string;
  strengths: string[];
  improvements: string[];
}

/**
 * Lists recent Commute Mock Interview scorecards stored in `JarvisMessage`
 * rows (`metadata.kind === "interview_scorecard"`) without leaking message IDs.
 */
export async function listRecentInterviewScorecards(
  limit = 8,
  prismaOverride?: {
    jarvisMessage?: {
      findMany(args?: unknown): Promise<
        Array<{
          id: string;
          createdAt: Date;
          metadata: unknown;
        }>
      >;
    };
  },
): Promise<RecentInterviewScorecardItem[]> {
  const prisma = prismaOverride ?? getPrisma();
  if (!prisma.jarvisMessage) return [];

  const rows = await prisma.jarvisMessage.findMany({
    where: {
      metadata: {
        path: ["kind"],
        equals: "interview_scorecard",
      },
    },
    orderBy: { createdAt: "desc" },
    take: Math.max(1, Math.min(25, limit)),
    select: {
      id: true,
      createdAt: true,
      metadata: true,
    },
  });

  const items: RecentInterviewScorecardItem[] = [];
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]!;
    const meta =
      row.metadata && typeof row.metadata === "object"
        ? (row.metadata as Record<string, unknown>)
        : null;
    if (meta?.kind !== "interview_scorecard") continue;
    const parsed = interviewScorecardSchema.safeParse(meta.scorecard);
    if (!parsed.success) continue;
    items.push({
      key: `${new Date(row.createdAt).toISOString()}-${i}`,
      createdAt: new Date(row.createdAt),
      overallScore: parsed.data.overallScore,
      clarityScore: parsed.data.clarityScore,
      technicalDepthScore: parsed.data.technicalDepthScore,
      summaryVerdict: parsed.data.summaryVerdict,
      strengths: parsed.data.strengths,
      improvements: parsed.data.improvements,
    });
  }

  return items;
}
