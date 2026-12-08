/**
 * @file goal-architect.ts
 * @description Goal Architect for JARVIS v7 Milestone 4.
 *              Calls `gemini-4-hydrogen` at thinking level `high` to decompose a Life OS
 *              goal into 2–3 workspace projects, 3–5 starter tasks, and 1–2 habits,
 *              then queues a `goal_blueprint` JarvisProposal rather than writing immediately.
 *
 * @responsibilities
 * - Validate the goal exists by title or id.
 * - Call Gemini 4 Hydrogen with a structured JSON schema (zod-validated).
 * - On parse failure, return a clean error without creating any rows.
 * - Create a `goal_blueprint` JarvisProposal with a no-id summary.
 *
 * @dependencies
 * - zod: Blueprint schema validation
 * - src/server/jarvis/router/gemini-hydrogen: GEMINI_4_HYDROGEN_MODEL, resolveGeminiThinkingLevel
 * - src/server/jarvis/provider-secret-service: resolveProviderKey
 * - src/server/jarvis/proposal-repository: createProposal
 * - src/server/jarvis/life-os/life-os-service: getLifeOsGoalById, listLifeOsGoals
 * - src/server/jarvis/formatters/telegram-templates: buildPendingProposalCard
 *
 * @usedBy
 * - src/app/api/admin/life-os/goals/[id]/decompose/route.ts
 * - src/server/jarvis/tool-orchestrator.ts (decomposeGoal tool)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { z } from "zod";
import {
  GEMINI_4_HYDROGEN_MODEL,
  resolveGeminiThinkingLevel,
} from "../router/gemini-hydrogen";
import { resolveProviderKey } from "../provider-secret-service";
import {
  createProposal,
  type JarvisProposalRecord,
  type ProposalPrismaClient,
} from "../proposal-repository";
import { buildPendingProposalCard } from "../formatters/telegram-templates";
import { stripInternalIds } from "../formatters/outbound-formatter";
import {
  formatAssistantIdentityDirective,
  interpolateAssistantName,
  resolveAssistantName,
} from "../default-persona";
import { getJarvisSettings } from "../voice-settings-repository";
import type { HydratedGoalNode } from "./life-os-service";

// ─── Blueprint Zod Schema ───────────────────────────────────────────────────

const blueprintProjectSchema = z.object({
  title: z.string().trim().min(1).max(120),
  summary: z.string().trim().max(240).optional(),
  priority: z.enum(["low", "medium", "high"]).default("medium"),
});

const blueprintTaskSchema = z.object({
  title: z.string().trim().min(1).max(200),
  projectTitle: z.string().trim().min(1).max(120),
  priority: z.enum(["low", "medium", "high", "urgent"]).default("medium"),
  dueDate: z.string().optional(),
});

const blueprintHabitSchema = z.object({
  name: z.string().trim().min(1).max(100),
  targetDays: z.number().int().min(1).max(7).default(5),
  description: z.string().trim().max(200).optional(),
});

export const goalBlueprintSchema = z.object({
  projects: z.array(blueprintProjectSchema).min(2).max(3),
  tasks: z.array(blueprintTaskSchema).min(3).max(5),
  habits: z.array(blueprintHabitSchema).min(1).max(2),
});

export type GoalBlueprint = z.infer<typeof goalBlueprintSchema>;

export interface DecomposeGoalResult {
  ok: boolean;
  proposalId?: string;
  proposal?: JarvisProposalRecord;
  summary?: string;
  card?: string;
  error?: string;
  blueprint?: GoalBlueprint;
}

// ─── Gemini call ────────────────────────────────────────────────────────────

async function callGeminiForBlueprint(
  goal: Pick<HydratedGoalNode, "title" | "note" | "horizon" | "goalType">,
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
  assistantName?: string | null,
): Promise<GoalBlueprint | null> {
  const resolvedAssistantName = resolveAssistantName(assistantName);
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${GEMINI_4_HYDROGEN_MODEL}:generateContent?key=${apiKey}`;
  const thinkingLevel = resolveGeminiThinkingLevel(
    GEMINI_4_HYDROGEN_MODEL,
    "high",
  );

  const systemPrompt =
    interpolateAssistantName(
      `${formatAssistantIdentityDirective(resolvedAssistantName)}

You are {{ASSISTANT_NAME}} Goal Architect. Decompose the given Life OS goal into a concrete execution plan.`,
      resolvedAssistantName,
    ) +
    `
Return ONLY valid JSON matching this schema (no markdown fences, no extra keys):
{
  "projects": [{ "title": string, "summary": string?, "priority": "low"|"medium"|"high" }],  // 2 to 3 items
  "tasks": [{ "title": string, "projectTitle": string, "priority": "low"|"medium"|"high"|"urgent", "dueDate": string? }],  // 3 to 5 items
  "habits": [{ "name": string, "targetDays": number 1-7, "description": string? }]  // 1 to 2 items
}
Rules:
- projects: 2 to 3. Each maps to a WorkspaceProject linked to this goal.
- tasks: 3 to 5. Each references one of the project titles above by exact string match.
- habits: 1 to 2. Daily/weekly actions that sustain this goal long-term.
- Use the goal's horizon and type to calibrate ambition. No ids anywhere.
- If a due date makes sense for a task, use ISO date format YYYY-MM-DD.`;

  const userPrompt = `Goal: "${goal.title}"
Horizon: ${goal.horizon}
Type: ${goal.goalType}
Note: ${goal.note ?? "none"}

Decompose this goal.`;

  const body = {
    system_instruction: { parts: [{ text: systemPrompt }] },
    contents: [{ role: "user", parts: [{ text: userPrompt }] }],
    generationConfig: {
      temperature: 0.3,
      maxOutputTokens: 1024,
      thinkingConfig: { thinkingLevel },
    },
  };

  const res = await fetchImpl(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });

  if (!res.ok) {
    return null;
  }

  const data = (await res.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const rawText = data.candidates?.[0]?.content?.parts?.[0]?.text?.trim() ?? "";
  if (!rawText) return null;

  // Strip any markdown code fences the model might add despite instructions
  const cleaned = rawText
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();

  try {
    const parsed = JSON.parse(cleaned) as unknown;
    const validated = goalBlueprintSchema.safeParse(parsed);
    return validated.success ? validated.data : null;
  } catch {
    return null;
  }
}

// ─── Main exported function ─────────────────────────────────────────────────

/**
 * Decomposes a Life OS goal into a blueprint and queues a `goal_blueprint` proposal.
 * Does NOT write any projects, tasks, or habits directly.
 */
export async function decomposeGoal(
  goal: Pick<
    HydratedGoalNode,
    "id" | "title" | "note" | "horizon" | "goalType" | "areaId"
  >,
  options?: {
    prisma?: ProposalPrismaClient;
    fetchImpl?: typeof fetch;
    geminiKeyOverride?: string | null;
  },
): Promise<DecomposeGoalResult> {
  const apiKey =
    options?.geminiKeyOverride !== undefined
      ? options.geminiKeyOverride
      : await resolveProviderKey("gemini").catch(() => null);

  if (!apiKey) {
    return {
      ok: false,
      error:
        "Gemini API key is not configured. Add it in Admin → Keys to enable Goal Architect.",
    };
  }

  const settings = await getJarvisSettings().catch(() => null);
  const assistantName = resolveAssistantName(settings);

  let blueprint: GoalBlueprint | null = null;
  try {
    blueprint = await callGeminiForBlueprint(
      goal,
      apiKey,
      options?.fetchImpl,
      assistantName,
    );
  } catch {
    return {
      ok: false,
      error:
        "Goal Architect encountered an error calling the model. Please try again.",
    };
  }

  if (!blueprint) {
    return {
      ok: false,
      error:
        "Goal Architect could not produce a valid plan from the model response. The goal may need a clearer title or note.",
    };
  }

  // Build a no-id summary
  const projectTitles = blueprint.projects.map((p) => p.title).join(", ");
  const habitNames = blueprint.habits.map((h) => h.name).join(", ");
  const summary = stripInternalIds(
    `Blueprint for "${goal.title}": ${blueprint.projects.length} projects (${projectTitles}), ${blueprint.tasks.length} tasks, habits (${habitNames})`,
  );

  const payload: Record<string, unknown> = {
    goalId: goal.id,
    goalTitle: goal.title,
    areaId: goal.areaId ?? null,
    projects: blueprint.projects,
    tasks: blueprint.tasks,
    habits: blueprint.habits,
  };

  try {
    const { proposal } = await createProposal(
      {
        source: "chat",
        kind: "goal_blueprint",
        summary,
        payload,
      },
      options?.prisma,
    );

    const card = buildPendingProposalCard({
      kind: "goal_blueprint",
      summary,
      impactPreview: `Will create ${blueprint.projects.length} projects, ${blueprint.tasks.length} tasks, and ${blueprint.habits.length} habit(s) linked to this goal.`,
      assistantName,
    });

    return {
      ok: true,
      proposalId: proposal.id,
      proposal,
      summary,
      card,
      blueprint,
    };
  } catch {
    return {
      ok: false,
      error:
        "Blueprint was generated but could not be queued as a proposal. Please try again.",
    };
  }
}
