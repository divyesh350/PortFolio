/**
 * @file prep-kit-service.ts
 * @description 1-Click Tailor Interview Prep Kit generator powered by Gemini 4 Hydrogen
 *              (`thinkingLevel: "high"`), cross-referencing the candidate's active ResumeDocument
 *              and target JobApplication JD to cache keyword gaps, tailoring bullets, cold DM,
 *              and top 5 predicted technical questions into `JobApplication.prepKitJson`.
 *
 * @responsibilities
 * - Load target `JobApplication` and active `ResumeDocument.summaryText`.
 * - Invoke Gemini 4 Hydrogen (`thinkingLevel: "high"`) structured JSON output.
 * - Validate against strict Zod `prepKitSchema` and persist to `JobApplication.prepKitJson`.
 *
 * @dependencies
 * - zod: Strict JSON schema validation
 * - @/server/db/prisma: getPrisma
 * - ../provider-secret-service: resolveProviderKey
 * - ../router/gemini-hydrogen: GEMINI_4_HYDROGEN_MODEL
 * - ../usage-log: recordApiUsage
 *
 * @usedBy
 * - src/app/api/jarvis/jobs/[id]/prep-kit/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { z } from "zod";
import { getPrisma } from "@/server/db/prisma";
import { resolveProviderKey } from "../provider-secret-service";
import { GEMINI_4_HYDROGEN_MODEL } from "../router/gemini-hydrogen";
import { recordApiUsage } from "../usage-log";

export const prepKitSchema = z.object({
  missingKeywords: z.array(z.string()).default([]),
  resumeTailoringTips: z.array(z.string()).default([]),
  coldOutreachDm: z.string().min(10),
  threeLinePitch: z.string().min(10),
  topInterviewQuestions: z
    .array(
      z.object({
        question: z.string(),
        focusArea: z.string(),
        talkingPoints: z.string(),
      }),
    )
    .default([]),
  generatedAt: z.string().optional(),
});

export type JobPrepKitPayload = z.infer<typeof prepKitSchema>;

export async function generateJobPrepKit(
  jobId: string,
  options?: {
    forceRegenerate?: boolean;
    apiKey?: string | null;
    fetchImpl?: typeof fetch;
    prismaOverride?: unknown;
  },
): Promise<JobPrepKitPayload> {
  const prisma = (options?.prismaOverride ?? getPrisma()) as ReturnType<
    typeof getPrisma
  >;

  const job = await prisma.jobApplication.findUnique({ where: { id: jobId } });
  if (!job) {
    throw new Error("Job application not found.");
  }

  if (!options?.forceRegenerate && job.prepKitJson) {
    const existing = prepKitSchema.safeParse(job.prepKitJson);
    if (existing.success) {
      return existing.data;
    }
  }

  const activeResume = await prisma.resumeDocument.findFirst({
    where: { isActive: true },
    orderBy: { version: "desc" },
    select: { summaryText: true },
  });

  const apiKey = options?.apiKey ?? (await resolveProviderKey("gemini"));
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is required to generate an Interview Prep Kit.",
    );
  }

  const fetchImpl = options?.fetchImpl ?? fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;
  const startMs = performance.now();

  const prompt = `Create a high-precision, zero-fluff Tailor Resume & Interview Prep Kit for Divyesh applying to this exact role. Return strict JSON matching:
{
  "missingKeywords": ["keyword 1", "keyword 2"],
  "resumeTailoringTips": ["bullet emphasis suggestion 1", "suggestion 2"],
  "coldOutreachDm": "Crisp 4-sentence DM to the hiring manager referencing specific relevant systems built",
  "threeLinePitch": "Sharp 3-line pitch on why Divyesh fits this role",
  "topInterviewQuestions": [
    {
      "question": "Technical or system design question specific to company & JD",
      "focusArea": "Architecture / AI Agents / Backend Scale",
      "talkingPoints": "Key concrete projects & metrics Divyesh should highlight"
    }
  ]
}

Candidate Resume Summary:
${activeResume?.summaryText ?? "Full-Stack & AI Engineer (Next.js, React, TypeScript, LangGraph, PostgreSQL/pgvector, Three.js)."}

Target Role: ${job.role} at ${job.company}
Location: ${job.location ?? job.notes ?? "Not specified"}
URL: ${job.sourceUrl ?? "Not provided"}
JD Summary:
${job.jdSummary ?? job.notes ?? "No detailed JD stored yet; tailor to role title and company tech profile."}`;

  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      "x-goog-api-key": apiKey,
    },
    body: JSON.stringify({
      contents: [{ role: "user", parts: [{ text: prompt }] }],
      generationConfig: {
        temperature: 0.25,
        responseMimeType: "application/json",
        thinkingConfig: { thinkingLevel: "HIGH" },
      },
    }),
  });

  const latencyMs = Math.round(performance.now() - startMs);
  if (!res.ok) {
    recordApiUsage({
      surface: "chat",
      operation: "completion",
      agentName: "PrepKitGenerator",
      provider: "gemini",
      model: GEMINI_4_HYDROGEN_MODEL,
      thinkingLevel: "high",
      latencyMs,
      statusCode: res.status,
      errorMessage: `HTTP ${res.status}`,
    });
    throw new Error(`Gemini Prep Kit failed (HTTP ${res.status}).`);
  }

  const data = (await res.json()) as {
    candidates?: Array<{ content?: { parts?: Array<{ text?: string }> } }>;
    usageMetadata?: {
      promptTokenCount?: number;
      candidatesTokenCount?: number;
      totalTokenCount?: number;
    };
  };

  recordApiUsage({
    surface: "chat",
    operation: "completion",
    agentName: "PrepKitGenerator",
    provider: "gemini",
    model: GEMINI_4_HYDROGEN_MODEL,
    thinkingLevel: "high",
    inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
    outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
    totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
    latencyMs,
    statusCode: 200,
  });

  const rawText = (data.candidates?.[0]?.content?.parts ?? [])
    .map((p) => p.text ?? "")
    .join("")
    .trim()
    .replace(/^```(?:json)?\s*/i, "")
    .replace(/\s*```$/i, "");

  const parsed = prepKitSchema.parse({
    ...(JSON.parse(rawText) as Record<string, unknown>),
    generatedAt: new Date().toISOString(),
  });

  await prisma.jobApplication.update({
    where: { id: jobId },
    data: { prepKitJson: parsed },
  });

  return parsed;
}
