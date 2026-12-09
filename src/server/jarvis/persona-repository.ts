/**
 * @file persona-repository.ts
 * @description Repository for JARVIS Persona versioning, meta-prompt synthesis,
 *              and atomic rollback transitions.
 *
 * @responsibilities
 * - Retrieve current active persona configuration with automatic seed fallback.
 * - Retrieve full historic version list.
 * - Atomically save a new persona version, deactivating previous active versions.
 * - Perform atomic one-click rollback by reactivating an earlier version without data loss.
 * - Propose system prompt mutations using the reasoning LLM tier and Zod schema validation.
 *
 * @dependencies
 * - zod: Schema validation for LLM structured output
 * - src/server/db/prisma.ts: Prisma database client
 * - src/server/jarvis/default-persona.ts: Canonical persona v1 constant
 * - src/server/jarvis/llm-router.ts: LLM completion dispatcher
 * - src/server/jarvis/types.ts: MetaPromptProposal interface
 *
 * @usedBy
 * - src/server/actions/jarvis.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { z } from "zod";

import { getPrisma } from "@/server/db/prisma";
import {
  DEFAULT_JARVIS_PERSONA_PROMPT,
  DEFAULT_JARVIS_PERSONA_SUMMARY,
  DEFAULT_JARVIS_PERSONA_VERSION,
  interpolateAssistantName,
  resolveAssistantName,
} from "./default-persona";
import { executeLlmCompletion } from "./llm-router";
import type { MetaPromptProposal } from "./types";
import { getJarvisSettings } from "./voice-settings-repository";

const metaPromptProposalSchema = z.object({
  systemPrompt: z
    .string()
    .min(50, "System prompt must be at least 50 characters."),
  changeSummary: z
    .string()
    .min(5, "Change summary must be at least 5 characters."),
});

export interface PersonaConfigItem {
  id: string;
  version: number;
  systemPrompt: string;
  changeSummary: string;
  isActive: boolean;
  createdAt: Date;
}

/**
 * Retrieves the currently active JARVIS persona configuration.
 * If no active persona exists, seeds and returns persona v1.
 */
export async function getActivePersona(): Promise<PersonaConfigItem> {
  const prisma = getPrisma();

  const active = await prisma.personaConfig.findFirst({
    where: { isActive: true },
    orderBy: { version: "desc" },
  });

  if (active) {
    return active;
  }

  // Fallback: If table is completely empty, create v1 seed
  const existingCount = await prisma.personaConfig.count();
  if (existingCount === 0) {
    return prisma.personaConfig.create({
      data: {
        version: DEFAULT_JARVIS_PERSONA_VERSION,
        systemPrompt: DEFAULT_JARVIS_PERSONA_PROMPT,
        changeSummary: DEFAULT_JARVIS_PERSONA_SUMMARY,
        isActive: true,
      },
    });
  }

  // If versions exist but none is marked active, activate the latest version
  const latest = await prisma.personaConfig.findFirst({
    orderBy: { version: "desc" },
  });

  if (latest) {
    return prisma.personaConfig.update({
      where: { id: latest.id },
      data: { isActive: true },
    });
  }

  throw new Error(
    "Unable to retrieve or initialize JARVIS persona configuration.",
  );
}

/**
 * Retrieves full persona version history ordered newest first.
 */
export async function getPersonaHistory(): Promise<PersonaConfigItem[]> {
  const prisma = getPrisma();
  return prisma.personaConfig.findMany({
    orderBy: { version: "desc" },
  });
}

/**
 * Saves a new persona version atomically.
 * Deactivates existing active persona, increments version number, and sets the new row as active.
 */
export async function saveNewPersonaVersion(
  systemPrompt: string,
  changeSummary: string,
): Promise<PersonaConfigItem> {
  const cleanPrompt = systemPrompt.trim();
  const cleanSummary = changeSummary.trim();

  if (!cleanPrompt) {
    throw new Error("System prompt cannot be empty.");
  }
  if (!cleanSummary) {
    throw new Error("Change summary cannot be empty.");
  }

  const prisma = getPrisma();

  const saved = await prisma.$transaction(async (tx) => {
    // 1. Deactivate all currently active versions
    await tx.personaConfig.updateMany({
      where: { isActive: true },
      data: { isActive: false },
    });

    // 2. Calculate next version number
    const maxAgg = await tx.personaConfig.aggregate({
      _max: { version: true },
    });
    const nextVersion = (maxAgg._max.version ?? 0) + 1;

    // 3. Create the new version
    return tx.personaConfig.create({
      data: {
        version: nextVersion,
        systemPrompt: cleanPrompt,
        changeSummary: cleanSummary,
        isActive: true,
      },
    });
  });

  await import("./hot-cache")
    .then((m) => m.invalidatePersonaHotCache())
    .catch(() => {});

  return saved;
}

/**
 * Rolls back to a previous persona version.
 * Reactivates the selected version row and deactivates others.
 * Historic records remain intact.
 */
export async function rollbackPersonaVersion(
  targetVersion: number,
): Promise<PersonaConfigItem> {
  const prisma = getPrisma();

  const restored = await prisma.$transaction(async (tx) => {
    const target = await tx.personaConfig.findUnique({
      where: {
        tenantId_version: { tenantId: "default", version: targetVersion },
      },
    });

    if (!target) {
      throw new Error(`Persona version ${targetVersion} does not exist.`);
    }

    // 1. Deactivate currently active version(s)
    await tx.personaConfig.updateMany({
      where: { isActive: true },
      data: { isActive: false },
    });

    // 2. Reactivate target version
    return tx.personaConfig.update({
      where: { id: target.id },
      data: { isActive: true },
    });
  });

  await import("./hot-cache")
    .then((m) => m.invalidatePersonaHotCache())
    .catch(() => {});

  return restored;
}

/**
 * Uses the reasoning LLM tier to synthesize an updated system prompt based on a plain-English instruction.
 * Returns proposed system prompt and a crisp change summary validated by Zod.
 */
export async function generateMetaPromptProposal(
  currentPrompt: string,
  instruction: string,
): Promise<MetaPromptProposal> {
  const trimmedInstruction = instruction.trim();
  if (!trimmedInstruction) {
    throw new Error("Instruction cannot be empty.");
  }

  const settings = await getJarvisSettings().catch(() => null);
  const assistantName = resolveAssistantName(settings);

  const metaSystemPrompt =
    interpolateAssistantName(
      `You are an expert prompt engineer and executive AI architect.
Your role is to update the {{ASSISTANT_NAME}} AI system prompt according to the user's instruction.

CRITICAL CONSTRAINTS:
1. Maintain {{ASSISTANT_NAME}}'s core identity: direct, executive, concise co-pilot for Divyesh Bakaraniya.`,
      assistantName,
    ) +
    `
2. Protect the 4 foundational pillars:
   - Pillar 1: Career & Technical Excellence (AI Engineering shift, MCA, rigorous code standards)
   - Pillar 2: Financial Discipline & Loan Payoff (debt velocity, expense scrutiny)
   - Pillar 3: Physical Performance & Gym (non-negotiable workout consistency)
   - Pillar 4: Venture Acceleration (Mezudion Technologies scaling, client delivery)
3. Incorporate the user's specific instruction accurately.
4. Output MUST be valid JSON adhering strictly to this schema:
{
  "systemPrompt": "string (the complete, updated prompt text)",
  "changeSummary": "string (crisp 1-2 sentence description of what changed and why)"
}`;

  const userContent = `CURRENT SYSTEM PROMPT:
${currentPrompt}

USER INSTRUCTION:
${trimmedInstruction}

Please generate the updated prompt in the specified JSON format.`;

  const result = await executeLlmCompletion({
    tier: "reasoning",
    messages: [
      { role: "system", content: metaSystemPrompt },
      { role: "user", content: userContent },
    ],
    temperature: 0.3,
    responseFormat: { type: "json_object" },
  });

  try {
    const parsedJson = JSON.parse(result.content);
    return metaPromptProposalSchema.parse(parsedJson);
  } catch (error) {
    console.error(
      "[JARVIS PersonaRepository] Failed to parse meta-prompt response:",
      result.content,
      error,
    );
    throw new Error(
      "Failed to parse proposed persona changes. The model response was not valid JSON.",
    );
  }
}
