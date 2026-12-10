/**
 * @file training-compiler.ts
 * @description Living Self-Training Vault compiler for JARVIS v6 (Milestone 3).
 *              Compiles Divyesh's PersonaConfig, active PersonaRules, active Resume,
 *              deduplicated KnowledgeEmbedding chunks, and AgentFeedback history into:
 *              1. `jarvis-master-dossier.md` (`gemini-4-hydrogen` XHIGH thinking)
 *              2. `jarvis-sft-dataset.jsonl` (ChatML SFT examples + 2/PersonaRule)
 *              3. `jarvis-dpo-pairs.jsonl` (Direct Preference Optimization pairs)
 *              Every record passes `redactSecrets()` before persistence or B2 upload.
 *
 * @responsibilities
 * - Gather all structured training sources from Neon Postgres (`gatherTrainingSources`).
 * - Compile a dense 5-section Markdown dossier (`compileMasterDossierMarkdown`).
 * - Build ChatML SFT and DPO JSONL datasets with Gemini-rewritten corrections (`compileSftAndDpoDatasets`).
 * - Upload snapshots (`training/snapshots/v{N}/...`) + latest (`training/latest/...`) to Backblaze B2,
 *   atomically persist `TrainingArtifact`, update `jarvis:hot:dossier:v1`, and log to `CronRunLog`.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ../cron-log-repository: recordCronRun, CronRunEngine
 * - ../persona-repository: getActivePersona
 * - ../persona-rules-repository: listPersonaRules, PersonaRuleRecord
 * - ../provider-secret-service: resolveProviderKey
 * - ../redaction: redactSecrets
 * - ../router/gemini-hydrogen: GEMINI_4_HYDROGEN_MODEL, resolveGeminiThinkingLevel
 * - ../storage/b2-client: buildTrainingSnapshotB2Keys, isB2Configured, TRAINING_LATEST_B2_KEYS, uploadB2Object
 * - ../usage-log: recordApiUsage
 * - ../voice-settings-repository: getJarvisSettings
 * - ./dossier-cache: setCachedMasterDossier
 *
 * @usedBy
 * - src/inngest/functions/self-trainer.ts
 * - src/server/jarvis/jobs/execution-router.ts
 * - src/app/api/admin/brain/training/download/route.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { getPrisma } from "@/server/db/prisma";
import {
  DEFAULT_ASSISTANT_NAME,
  formatAssistantIdentityDirective,
  interpolateAssistantName,
  resolveAssistantName,
  resolveUserSalutation,
} from "../default-persona";
import { recordCronRun, type CronRunEngine } from "../cron-log-repository";
import { getActivePersona } from "../persona-repository";
import {
  listPersonaRules,
  type PersonaRuleRecord,
} from "../persona-rules-repository";
import { resolveProviderKey } from "../provider-secret-service";
import { redactSecrets } from "../redaction";
import {
  GEMINI_4_HYDROGEN_MODEL,
  resolveGeminiThinkingLevel,
} from "../router/gemini-hydrogen";
import {
  buildTrainingSnapshotB2Keys,
  isB2Configured,
  TRAINING_LATEST_B2_KEYS,
  uploadB2Object,
} from "../storage/b2-client";
import { recordApiUsage } from "../usage-log";
import { getJarvisSettings } from "../voice-settings-repository";
import { setCachedMasterDossier } from "./dossier-cache";

export const DOSSIER_SECTION_HEADINGS = [
  "# Identity & Operating Rules",
  "# Career, Stack & Verified Metrics",
  "# Active Projects & Ventures",
  "# Habits, Routines & Guardrails",
  "# Learned Do's and Don'ts",
] as const;

export interface TrainingMemorySnippet {
  id: string;
  category: string;
  title: string | null;
  content: string;
  isPublic: boolean;
}

export interface TrainingFeedbackSample {
  feedbackId: string;
  messageId: string;
  agentName: string;
  rating: number;
  correction: string | null;
  userPrompt: string;
  assistantReply: string;
}

function metadataMarksGmail(metadata: unknown): boolean {
  if (!metadata || typeof metadata !== "object") return false;
  const sources =
    (metadata as { untrustedSources?: string[] }).untrustedSources ?? [];
  return sources.map((entry) => entry.toLowerCase()).includes("gmail");
}

export function isGmailDerivedTrainingRow(
  metadata: unknown,
  content?: string,
): boolean {
  if (metadataMarksGmail(metadata)) return true;
  if (content && content.length > 200) {
    const lower = content.toLowerCase();
    if (
      lower.includes("subject:") &&
      (lower.includes("from:") || lower.includes("inbox"))
    ) {
      return true;
    }
  }
  return false;
}

export interface TrainingSourcesPayload {
  nextVersion: number;
  paused: boolean;
  preferredAddress?: string | null;
  assistantName?: string | null;
  persona: {
    version: number;
    systemPrompt: string;
    changeSummary: string;
  } | null;
  personaRules: Array<{
    id: string;
    ruleText: string;
    scope: string;
  }>;
  resume: {
    version: number;
    fileName: string;
    summaryText: string;
    parsedHighlights: string;
  } | null;
  memoriesByCategory: Record<string, TrainingMemorySnippet[]>;
  feedbackSamples: TrainingFeedbackSample[];
}

export interface CompiledDossierOutput {
  dossierMarkdown: string;
  dossierTokenCount: number;
}

export interface ChatMlSftRecord {
  messages: Array<{
    role: "system" | "user" | "assistant";
    content: string;
  }>;
}

export interface DpoPairRecord {
  prompt: string;
  chosen: string;
  rejected: string;
}

export interface CompiledDatasetsOutput {
  sftJsonl: string;
  dpoJsonl: string;
  sftExampleCount: number;
  dpoPairCount: number;
}

export interface TrainingCompileResult {
  version: number;
  dossierTokenCount: number;
  sftExampleCount: number;
  dpoPairCount: number;
  dossierB2Key: string | null;
  sftB2Key: string | null;
  dpoB2Key: string | null;
  skippedReason?: string;
}

export interface CompilerLlmDeps {
  geminiKeyOverride?: string | null;
  fetchImpl?: typeof fetch;
}

const DOSSIER_CATEGORIES = [
  "career",
  "finance",
  "habit",
  "venture",
  "personal",
] as const;

const MAX_REWRITES_PER_RUN = 12;

/**
 * Applies `redactSecrets()` plus Postgres/Redis URI credential scrubbing for
 * compiled Master Dossiers and portable SFT/DPO datasets.
 */
export function redactTrainingText(text: string): string {
  return redactSecrets(text).replace(
    /\b(postgres(?:ql)?|rediss?):\/\/([^:\s]+):([^@\s]+)@/gi,
    "$1://$2:[REDACTED_SECRET]@",
  );
}

export function estimateTokenCount(text: string): number {
  const trimmed = text.trim();
  if (!trimmed) return 0;
  return Math.max(1, Math.ceil(trimmed.length / 4));
}

function summarizeParsedResumeJson(parsedJson: unknown): string {
  if (!parsedJson || typeof parsedJson !== "object") return "";
  try {
    return JSON.stringify(parsedJson).slice(0, 3000);
  } catch {
    return "";
  }
}

/**
 * Loads all active training sources from Neon Postgres for dossier and dataset synthesis.
 * Intentionally returns zero API keys so outputs serialize safely across Inngest steps.
 */
export async function gatherTrainingSources(): Promise<TrainingSourcesPayload> {
  const prisma = getPrisma();

  const [
    settings,
    persona,
    rules,
    activeResume,
    memoryRows,
    feedbackRows,
    recentMessages,
    latestArtifact,
  ] = await Promise.all([
    getJarvisSettings().catch(() => null),
    getActivePersona().catch(() => null),
    listPersonaRules({ activeOnly: true }).catch(
      () => [] as PersonaRuleRecord[],
    ),
    prisma.resumeDocument
      .findFirst({
        where: { isActive: true },
        orderBy: { version: "desc" },
        select: {
          version: true,
          fileName: true,
          summaryText: true,
          parsedJson: true,
        },
      })
      .catch(() => null),
    prisma.knowledgeEmbedding
      .findMany({
        where: { isActive: true, ingestStatus: "ready" },
        orderBy: { createdAt: "desc" },
        take: 140,
        select: {
          id: true,
          category: true,
          title: true,
          content: true,
          isPublic: true,
        },
      })
      .catch(() => []),
    prisma.agentFeedback
      .findMany({
        orderBy: { createdAt: "desc" },
        take: 80,
        select: {
          id: true,
          messageId: true,
          agentName: true,
          rating: true,
          correction: true,
        },
      })
      .catch(() => []),
    prisma.jarvisMessage
      .findMany({
        orderBy: { createdAt: "asc" },
        take: 300,
        select: {
          id: true,
          role: true,
          content: true,
          metadata: true,
        },
      })
      .catch(() => []),
    prisma.trainingArtifact
      .findFirst({
        orderBy: { version: "desc" },
        select: { version: true },
      })
      .catch(() => null),
  ]);

  const memoriesByCategory: Record<string, TrainingMemorySnippet[]> = {};
  const seenContent = new Set<string>();
  for (const cat of DOSSIER_CATEGORIES) {
    memoriesByCategory[cat] = [];
  }

  for (const row of memoryRows) {
    const normalizedKey = `${row.category}:${row.content.trim().toLowerCase()}`;
    if (seenContent.has(normalizedKey)) continue;
    seenContent.add(normalizedKey);
    const bucket = memoriesByCategory[row.category] ?? [];
    if (bucket.length < 15) {
      bucket.push({
        id: row.id,
        category: row.category,
        title: row.title,
        content: row.content,
        isPublic: row.isPublic,
      });
      memoriesByCategory[row.category] = bucket;
    }
  }

  const msgIndexById = new Map<string, number>();
  recentMessages.forEach((m, idx) => msgIndexById.set(m.id, idx));

  const feedbackSamples: TrainingFeedbackSample[] = [];
  for (const fb of feedbackRows) {
    if (fb.rating !== 1 && fb.rating !== -1) continue;
    const idx = msgIndexById.get(fb.messageId);
    if (idx === undefined) continue;
    const assistantMsg = recentMessages[idx];
    if (!assistantMsg?.content?.trim()) continue;
    if (
      isGmailDerivedTrainingRow(assistantMsg.metadata, assistantMsg.content)
    ) {
      continue;
    }

    let userPrompt = "";
    for (let cursor = idx - 1; cursor >= 0; cursor--) {
      if (recentMessages[cursor]?.role === "user") {
        userPrompt = recentMessages[cursor]!.content;
        break;
      }
    }
    if (!userPrompt.trim()) continue;
    const userMeta =
      recentMessages[idx - 1]?.role === "user"
        ? recentMessages[idx - 1]?.metadata
        : undefined;
    if (isGmailDerivedTrainingRow(userMeta, userPrompt)) continue;

    feedbackSamples.push({
      feedbackId: fb.id,
      messageId: fb.messageId,
      agentName: fb.agentName,
      rating: fb.rating,
      correction: fb.correction,
      userPrompt,
      assistantReply: assistantMsg.content,
    });
  }

  return {
    nextVersion: (latestArtifact?.version ?? 0) + 1,
    paused: Boolean(settings?.systemJobStates?.selfTrainerPaused),
    preferredAddress: settings?.preferredAddress ?? null,
    assistantName: resolveAssistantName(settings),
    persona: persona
      ? {
          version: persona.version,
          systemPrompt: persona.systemPrompt,
          changeSummary: persona.changeSummary,
        }
      : null,
    personaRules: rules.map((r) => ({
      id: r.id,
      ruleText: r.ruleText,
      scope: r.scope,
    })),
    resume: activeResume
      ? {
          version: activeResume.version,
          fileName: activeResume.fileName,
          summaryText: activeResume.summaryText,
          parsedHighlights: summarizeParsedResumeJson(activeResume.parsedJson),
        }
      : null,
    memoriesByCategory,
    feedbackSamples,
  };
}

/**
 * Deterministic fallback Markdown dossier if Gemini API is unavailable or fails.
 */
export function buildFallbackMasterDossier(
  sources: TrainingSourcesPayload,
): string {
  const careerMems = (sources.memoriesByCategory.career ?? [])
    .slice(0, 8)
    .map((m) => `- ${m.title ? `**${m.title}**: ` : ""}${m.content}`)
    .join("\n");
  const ventureMems = (sources.memoriesByCategory.venture ?? [])
    .slice(0, 8)
    .map((m) => `- ${m.title ? `**${m.title}**: ` : ""}${m.content}`)
    .join("\n");
  const habitMems = [
    ...(sources.memoriesByCategory.habit ?? []),
    ...(sources.memoriesByCategory.finance ?? []),
  ]
    .slice(0, 8)
    .map((m) => `- [${m.category}] ${m.content}`)
    .join("\n");
  const personalMems = (sources.memoriesByCategory.personal ?? [])
    .slice(0, 6)
    .map((m) => `- ${m.content}`)
    .join("\n");

  const salutation = resolveUserSalutation({
    preferredAddress: sources.preferredAddress,
  });
  const assistantName = resolveAssistantName({
    assistantName: sources.assistantName,
  });
  const ownerLabel =
    salutation === "Divyesh" ? "Divyesh Bakaraniya" : salutation;

  const rulesBlock =
    sources.personaRules.length > 0
      ? sources.personaRules
          .map((r) => `- [${r.scope}] ${r.ruleText}`)
          .join("\n")
      : `- Deliver concise, metric-grounded answers calibrated to ${ownerLabel}.`;

  const correctionsBlock = sources.feedbackSamples
    .filter((f) => f.rating === -1 && f.correction?.trim())
    .slice(0, 8)
    .map((f) => `- [${f.agentName}] ${f.correction!.trim()}`)
    .join("\n");

  const rawDossier = interpolateAssistantName(
    [
      "# Identity & Operating Rules",
      formatAssistantIdentityDirective("{{ASSISTANT_NAME}}"),
      sources.persona?.systemPrompt
        ? sources.persona.systemPrompt.slice(0, 1200)
        : `${ownerLabel} — Full-Stack & AI Engineer.`,
      personalMems ||
        "- Focused on high-leverage engineering, career velocity, and clean execution.",
      "",
      "# Career, Stack & Verified Metrics",
      sources.resume
        ? `Active Resume v${sources.resume.version} (${sources.resume.fileName}):\n${sources.resume.summaryText.slice(0, 2200)}`
        : "Full-Stack & AI Engineer skilled in Next.js, TypeScript, React, LangGraph, and PostgreSQL/pgvector.",
      careerMems,
      "",
      "# Active Projects & Ventures",
      ventureMems ||
        "- Mezudion & Interactive AI Portfolio ({{ASSISTANT_NAME}} Command Deck v6).",
      "",
      "# Habits, Routines & Guardrails",
      habitMems ||
        "- Daily IST routines tracked via QStash/Inngest schedule windows and habits.",
      "",
      "# Learned Do's and Don'ts",
      rulesBlock,
      correctionsBlock,
    ]
      .filter((line) => line !== undefined)
      .join("\n"),
    assistantName,
  );

  return redactTrainingText(rawDossier);
}

/**
 * Compiles `jarvis-master-dossier.md` (`1,500–2,500` target tokens) via Gemini 4 Hydrogen (`XHIGH`),
 * enforcing `redactSecrets()` before returning.
 */
export async function compileMasterDossierMarkdown(
  sources: TrainingSourcesPayload,
  deps?: CompilerLlmDeps,
): Promise<CompiledDossierOutput> {
  const startMs = performance.now();
  const apiKey =
    deps?.geminiKeyOverride !== undefined
      ? deps.geminiKeyOverride
      : await resolveProviderKey("gemini").catch(() => null);

  const { buildLifeOsHierarchyMarkdown } =
    await import("../life-os/dossier-life-os-appendix");

  if (!apiKey) {
    const lifeOsAppendix = await buildLifeOsHierarchyMarkdown();
    const fallback = buildFallbackMasterDossier(sources) + lifeOsAppendix;
    return {
      dossierMarkdown: fallback,
      dossierTokenCount: estimateTokenCount(fallback),
    };
  }

  const memoriesText = Object.entries(sources.memoriesByCategory)
    .map(([category, items]) => {
      if (items.length === 0) return "";
      const lines = items
        .map((m) => `- ${m.title ? `[${m.title}] ` : ""}${m.content}`)
        .join("\n");
      return `## Category: ${category}\n${lines}`;
    })
    .filter(Boolean)
    .join("\n\n");

  const rulesText = sources.personaRules
    .map((r) => `- (${r.scope}) ${r.ruleText}`)
    .join("\n");

  const correctionsText = sources.feedbackSamples
    .filter((f) => f.rating === -1 && f.correction?.trim())
    .slice(0, 12)
    .map((f) => `- [${f.agentName}] ${f.correction!.trim()}`)
    .join("\n");

  const salutation = resolveUserSalutation({
    preferredAddress: sources.preferredAddress,
  });
  const assistantName = resolveAssistantName({
    assistantName: sources.assistantName,
  });
  const ownerLabel =
    salutation === "Divyesh" ? "Divyesh Bakaraniya" : salutation;

  const prompt = interpolateAssistantName(
    `${formatAssistantIdentityDirective("{{ASSISTANT_NAME}}")}
Synthesize a dense, contradiction-free Master Reference Dossier (target 1,500 to 2,500 tokens) for ${ownerLabel}'s personal AI operator {{ASSISTANT_NAME}}.
Address the user as "${salutation}" where applicable.

Use ONLY these exact 5 top-level Markdown headings in order:
# Identity & Operating Rules
# Career, Stack & Verified Metrics
# Active Projects & Ventures
# Habits, Routines & Guardrails
# Learned Do's and Don'ts

STRICT GROUNDING RULES:
- Include only facts directly supported by the inputs below. Never fabricate metrics, dates, salaries, or project names.
- Never output API keys, passwords, Bearer tokens, or private database credentials.
- Write tight, structured Markdown bullets suitable as a cached LLM prefix prompt.

Active Persona Prompt:
${(sources.persona?.systemPrompt || "{{ASSISTANT_NAME}} Personal Operator").slice(0, 1500)}

Active Persona Rules:
${rulesText || "- None recorded yet."}

Active Resume (v${sources.resume?.version ?? 0}):
${(sources.resume?.summaryText || "None uploaded").slice(0, 3200)}
Highlights JSON: ${(sources.resume?.parsedHighlights || "{}").slice(0, 2000)}

Active Categorized Memories:
${(memoriesText || "None stored yet.").slice(0, 8000)}

Learned Feedback Corrections:
${correctionsText || "- None recorded yet."}`,
    assistantName,
  );

  try {
    const fetchImpl = deps?.fetchImpl ?? fetch;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;
    const thinkingLevel = resolveGeminiThinkingLevel(
      GEMINI_4_HYDROGEN_MODEL,
      "xhigh",
    );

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
          thinkingConfig: { thinkingLevel },
        },
      }),
    });

    const latencyMs = Math.round(performance.now() - startMs);
    if (!res.ok) {
      recordApiUsage({
        surface: "chat",
        operation: "completion",
        agentName: "SelfTrainingDossier",
        provider: "gemini",
        model: GEMINI_4_HYDROGEN_MODEL,
        thinkingLevel: "xhigh",
        latencyMs,
        statusCode: res.status,
        errorMessage: `HTTP ${res.status}`,
      });
      throw new Error(`Gemini dossier compile failed (HTTP ${res.status}).`);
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
      agentName: "SelfTrainingDossier",
      provider: "gemini",
      model: GEMINI_4_HYDROGEN_MODEL,
      thinkingLevel: "xhigh",
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
      latencyMs,
      statusCode: 200,
    });

    const rawText = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();

    if (!rawText) {
      throw new Error("Empty Gemini dossier response.");
    }

    const lifeOsAppendix = await buildLifeOsHierarchyMarkdown();
    const sanitized = redactTrainingText(rawText + lifeOsAppendix);
    return {
      dossierMarkdown: sanitized,
      dossierTokenCount: estimateTokenCount(sanitized),
    };
  } catch (err) {
    console.warn(
      "[TrainingCompiler] Gemini dossier compile failed, using deterministic fallback:",
      err,
    );
    const lifeOsAppendix = await buildLifeOsHierarchyMarkdown();
    const fallback = buildFallbackMasterDossier(sources) + lifeOsAppendix;
    return {
      dossierMarkdown: fallback,
      dossierTokenCount: estimateTokenCount(fallback),
    };
  }
}

async function generateGoldenCorrectionReply(
  sample: TrainingFeedbackSample,
  dossierExcerpt: string,
  deps?: CompilerLlmDeps,
  salutation = "Divyesh",
  assistantName = DEFAULT_ASSISTANT_NAME,
): Promise<string> {
  const correction = (sample.correction ?? "").trim();
  const fallbackGolden = correction
    ? `Adjusted response following your preference (${correction}): ${sample.assistantReply}`
    : sample.assistantReply;

  const apiKey =
    deps?.geminiKeyOverride !== undefined
      ? deps.geminiKeyOverride
      : await resolveProviderKey("gemini").catch(() => null);

  if (!apiKey || !correction) {
    return fallbackGolden;
  }

  const startMs = performance.now();
  try {
    const fetchImpl = deps?.fetchImpl ?? fetch;
    const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent`;
    const thinkingLevel = resolveGeminiThinkingLevel(
      GEMINI_4_HYDROGEN_MODEL,
      "medium",
    );

    const prompt = interpolateAssistantName(
      `Rewrite the rejected {{ASSISTANT_NAME}} assistant reply into an ideal golden assistant reply that strictly satisfies the user's feedback correction. Return ONLY the rewritten assistant reply text (no JSON, no explanation).

Agent: ${sample.agentName}
Dossier Context Excerpt:
${dossierExcerpt.slice(0, 1200)}

User Prompt:
${sample.userPrompt}

Rejected Assistant Reply:
${sample.assistantReply}

Required Correction from ${salutation}:
${correction}`,
      assistantName,
    );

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
          thinkingConfig: { thinkingLevel },
        },
      }),
    });

    const latencyMs = Math.round(performance.now() - startMs);
    if (!res.ok) {
      recordApiUsage({
        surface: "chat",
        operation: "completion",
        agentName: "SelfTrainingSftRewrite",
        provider: "gemini",
        model: GEMINI_4_HYDROGEN_MODEL,
        thinkingLevel: "medium",
        latencyMs,
        statusCode: res.status,
        errorMessage: `HTTP ${res.status}`,
      });
      return fallbackGolden;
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
      agentName: "SelfTrainingSftRewrite",
      provider: "gemini",
      model: GEMINI_4_HYDROGEN_MODEL,
      thinkingLevel: "medium",
      inputTokens: data.usageMetadata?.promptTokenCount ?? 0,
      outputTokens: data.usageMetadata?.candidatesTokenCount ?? 0,
      totalTokens: data.usageMetadata?.totalTokenCount ?? 0,
      latencyMs,
      statusCode: 200,
    });

    const rewritten = (data.candidates?.[0]?.content?.parts ?? [])
      .map((p) => p.text ?? "")
      .join("")
      .trim();

    return rewritten || fallbackGolden;
  } catch {
    return fallbackGolden;
  }
}

function buildSyntheticPairsForRule(
  rule: { id: string; ruleText: string; scope: string },
  systemPrompt: string,
  salutation = "Divyesh",
): ChatMlSftRecord[] {
  const scopeLabel = rule.scope === "global" ? "general" : rule.scope;
  const cleanRule = rule.ruleText.trim();

  return [
    {
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Before answering this ${scopeLabel} task, confirm how you apply ${salutation}'s standing rule.`,
        },
        {
          role: "assistant",
          content: `Understood. For ${scopeLabel} requests, I will strictly follow this rule: ${cleanRule}`,
        },
      ],
    },
    {
      messages: [
        { role: "system", content: systemPrompt },
        {
          role: "user",
          content: `Handle a ${scopeLabel} update while respecting all active persona guardrails.`,
        },
        {
          role: "assistant",
          content: `Applying your ${scopeLabel} preference ("${cleanRule}") across structure, tone, and data formatting for this response.`,
        },
      ],
    },
  ];
}

function redactChatMlRecord(record: ChatMlSftRecord): ChatMlSftRecord {
  return {
    messages: record.messages.map((m) => ({
      role: m.role,
      content: redactTrainingText(m.content),
    })),
  };
}

function redactDpoRecord(record: DpoPairRecord): DpoPairRecord {
  return {
    prompt: redactTrainingText(record.prompt),
    chosen: redactTrainingText(record.chosen),
    rejected: redactTrainingText(record.rejected),
  };
}

/**
 * Compiles ChatML SFT (`jarvis-sft-dataset.jsonl`) and DPO alignment pairs (`jarvis-dpo-pairs.jsonl`)
 * from verified 👍 turns, Gemini-rewritten 👎 corrections, and 2 synthetic pairs per active PersonaRule.
 * Every record runs through `redactSecrets()` prior to serialization.
 */
export async function compileSftAndDpoDatasets(
  sources: TrainingSourcesPayload,
  dossierMarkdown: string,
  deps?: CompilerLlmDeps,
): Promise<CompiledDatasetsOutput> {
  const salutation = resolveUserSalutation({
    preferredAddress: sources.preferredAddress,
  });
  const assistantName = resolveAssistantName({
    assistantName: sources.assistantName,
  });
  const ownerLabel =
    salutation === "Divyesh" ? "Divyesh Bakaraniya" : salutation;
  const systemAnchor = redactTrainingText(
    interpolateAssistantName(
      `${formatAssistantIdentityDirective("{{ASSISTANT_NAME}}")} You are {{ASSISTANT_NAME}}, ${ownerLabel}'s personal AI operator. Address the user as "${salutation}". Grounds:\n${dossierMarkdown.slice(0, 1400)}`,
      assistantName,
    ),
  );

  const sftRecords: ChatMlSftRecord[] = [];
  const dpoRecords: DpoPairRecord[] = [];
  let rewriteCount = 0;

  for (const sample of sources.feedbackSamples) {
    if (sample.rating === 1) {
      sftRecords.push(
        redactChatMlRecord({
          messages: [
            { role: "system", content: systemAnchor },
            { role: "user", content: sample.userPrompt },
            { role: "assistant", content: sample.assistantReply },
          ],
        }),
      );
      continue;
    }

    if (sample.rating === -1 && sample.correction?.trim()) {
      const goldenReply =
        rewriteCount < MAX_REWRITES_PER_RUN
          ? await generateGoldenCorrectionReply(
              sample,
              dossierMarkdown,
              deps,
              salutation,
              assistantName,
            )
          : `Adjusted per correction (${sample.correction.trim()}): ${sample.assistantReply}`;
      if (rewriteCount < MAX_REWRITES_PER_RUN) rewriteCount++;

      sftRecords.push(
        redactChatMlRecord({
          messages: [
            { role: "system", content: systemAnchor },
            { role: "user", content: sample.userPrompt },
            { role: "assistant", content: goldenReply },
          ],
        }),
      );

      dpoRecords.push(
        redactDpoRecord({
          prompt: sample.userPrompt,
          chosen: goldenReply,
          rejected: sample.assistantReply,
        }),
      );
    }
  }

  for (const rule of sources.personaRules) {
    for (const pair of buildSyntheticPairsForRule(
      rule,
      systemAnchor,
      salutation,
    )) {
      sftRecords.push(redactChatMlRecord(pair));
    }
  }

  const sftJsonl = sftRecords.map((r) => JSON.stringify(r)).join("\n");
  const dpoJsonl = dpoRecords.map((r) => JSON.stringify(r)).join("\n");

  return {
    sftJsonl,
    dpoJsonl,
    sftExampleCount: sftRecords.length,
    dpoPairCount: dpoRecords.length,
  };
}

/**
 * Publishes compiled dossier & JSONL datasets to Backblaze B2 (`snapshots/v{N}/` & `latest/`),
 * atomically persists `TrainingArtifact` in Neon Postgres, updates Singapore Redis cache
 * (`jarvis:hot:dossier:v1`), and records `CronRunLog`.
 */
export async function publishTrainingArtifacts(input: {
  version: number;
  dossierMarkdown: string;
  dossierTokenCount: number;
  sftJsonl: string;
  sftExampleCount: number;
  dpoJsonl: string;
  dpoPairCount: number;
  engine?: CronRunEngine;
  skipCronLog?: boolean;
  latencyMs?: number;
}): Promise<TrainingCompileResult> {
  const startMs = performance.now();
  const engine = input.engine ?? "qstash";
  const redactedDossier = redactTrainingText(input.dossierMarkdown);

  let dossierB2Key: string | null = null;
  let sftB2Key: string | null = null;
  let dpoB2Key: string | null = null;

  const b2Ready = await isB2Configured().catch(() => false);
  if (b2Ready) {
    const snap = buildTrainingSnapshotB2Keys(input.version);
    try {
      await Promise.all([
        uploadB2Object({
          key: snap.dossier,
          body: Buffer.from(redactedDossier, "utf-8"),
          contentType: "text/markdown; charset=utf-8",
        }),
        uploadB2Object({
          key: TRAINING_LATEST_B2_KEYS.dossier,
          body: Buffer.from(redactedDossier, "utf-8"),
          contentType: "text/markdown; charset=utf-8",
        }),
        uploadB2Object({
          key: snap.sft,
          body: Buffer.from(input.sftJsonl, "utf-8"),
          contentType: "application/x-ndjson; charset=utf-8",
        }),
        uploadB2Object({
          key: TRAINING_LATEST_B2_KEYS.sft,
          body: Buffer.from(input.sftJsonl, "utf-8"),
          contentType: "application/x-ndjson; charset=utf-8",
        }),
        uploadB2Object({
          key: snap.dpo,
          body: Buffer.from(input.dpoJsonl, "utf-8"),
          contentType: "application/x-ndjson; charset=utf-8",
        }),
        uploadB2Object({
          key: TRAINING_LATEST_B2_KEYS.dpo,
          body: Buffer.from(input.dpoJsonl, "utf-8"),
          contentType: "application/x-ndjson; charset=utf-8",
        }),
      ]);
      dossierB2Key = snap.dossier;
      sftB2Key = snap.sft;
      dpoB2Key = snap.dpo;
    } catch (err) {
      console.warn(
        "[TrainingCompiler] Backblaze B2 upload failed; persisting dossierText in Postgres:",
        err,
      );
      dossierB2Key = null;
      sftB2Key = null;
      dpoB2Key = null;
    }
  }

  const prisma = getPrisma();
  await prisma.$transaction(async (tx) => {
    await tx.trainingArtifact.updateMany({
      where: { isLatest: true },
      data: { isLatest: false },
    });
    await tx.trainingArtifact.upsert({
      where: {
        tenantId_version: { tenantId: "default", version: input.version },
      },
      create: {
        version: input.version,
        dossierB2Key,
        sftB2Key,
        dpoB2Key,
        dossierTokenCount: input.dossierTokenCount,
        sftExampleCount: input.sftExampleCount,
        dpoPairCount: input.dpoPairCount,
        dossierText: redactedDossier,
        isLatest: true,
      },
      update: {
        dossierB2Key,
        sftB2Key,
        dpoB2Key,
        dossierTokenCount: input.dossierTokenCount,
        sftExampleCount: input.sftExampleCount,
        dpoPairCount: input.dpoPairCount,
        dossierText: redactedDossier,
        isLatest: true,
      },
    });
  });

  await setCachedMasterDossier(redactedDossier);

  const latencyMs = input.latencyMs ?? Math.round(performance.now() - startMs);
  if (!input.skipCronLog) {
    await recordCronRun({
      jobKey: "system:self_trainer",
      jobKind: "system",
      engine,
      status: "ok",
      summary: `Compiled v${input.version}: ${input.dossierTokenCount} dossier tokens, ${input.sftExampleCount} SFT examples, ${input.dpoPairCount} DPO pairs${dossierB2Key ? " (B2 synced)" : " (Postgres-only)"}`,
      latencyMs,
    });
  }

  return {
    version: input.version,
    dossierTokenCount: input.dossierTokenCount,
    sftExampleCount: input.sftExampleCount,
    dpoPairCount: input.dpoPairCount,
    dossierB2Key,
    sftB2Key,
    dpoB2Key,
  };
}

/**
 * Full inline Living Self-Training compilation entrypoint (used on failover, manual inline fallback,
 * or bounded execution outside Inngest step replay).
 */
export async function runSelfTrainingCompilation(options?: {
  engine?: CronRunEngine;
  skipCronLog?: boolean;
  forceRun?: boolean;
}): Promise<TrainingCompileResult> {
  const startMs = performance.now();
  const engine = options?.engine ?? "qstash";
  const sources = await gatherTrainingSources();

  if (sources.paused && !options?.forceRun) {
    if (!options?.skipCronLog) {
      await recordCronRun({
        jobKey: "system:self_trainer",
        jobKind: "system",
        engine,
        status: "skipped",
        summary: "Living Self-Training Compiler paused on /admin/schedules",
        latencyMs: Math.round(performance.now() - startMs),
      });
    }
    return {
      version: Math.max(0, sources.nextVersion - 1),
      dossierTokenCount: 0,
      sftExampleCount: 0,
      dpoPairCount: 0,
      dossierB2Key: null,
      sftB2Key: null,
      dpoB2Key: null,
      skippedReason: "paused",
    };
  }

  const dossier = await compileMasterDossierMarkdown(sources);
  const datasets = await compileSftAndDpoDatasets(
    sources,
    dossier.dossierMarkdown,
  );

  return publishTrainingArtifacts({
    version: sources.nextVersion,
    dossierMarkdown: dossier.dossierMarkdown,
    dossierTokenCount: dossier.dossierTokenCount,
    sftJsonl: datasets.sftJsonl,
    sftExampleCount: datasets.sftExampleCount,
    dpoJsonl: datasets.dpoJsonl,
    dpoPairCount: datasets.dpoPairCount,
    engine,
    skipCronLog: options?.skipCronLog,
    latencyMs: Math.round(performance.now() - startMs),
  });
}
