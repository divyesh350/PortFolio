/**
 * @file jarvis.actions.ts
 * @description Next.js Server Actions for JARVIS Brain management, prompt versioning,
 *              semantic memory inspection, and test chat orchestration.
 *
 * @responsibilities
 * - Enforce admin authentication via requireAdminSession() on all actions.
 * - Validate payloads with Zod schemas.
 * - Sanitize pasted secrets and credentials before prompt submission.
 * - Guarantee zero portfolio cache invalidation (JARVIS data is strictly admin-isolated).
 * - Return structured success/error results for UI consumption.
 *
 * @dependencies
 * - src/server/auth/session.ts: Admin JWT guard
 * - src/server/db/prisma.ts: Training artifact lookup
 * - src/server/jarvis/storage/b2-client.ts: isB2Configured
 * - src/server/jarvis/chat-service.ts: Chat orchestration
 * - src/server/jarvis/memory-repository.ts: Memory CRUD & similarity
 * - src/server/jarvis/persona-repository.ts: Persona versioning & mutation
 * - src/server/jarvis/redaction.ts: Secret sanitization
 * - src/server/validators/jarvis.schema.ts: Zod validation schemas
 *
 * @usedBy
 * - src/components/admin/brain/*
 * - src/app/admin/(dashboard)/brain/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use server";

import { navigation } from "next/cache";
import {
  getSessionFromCookies,
  requireAdminSession,
} from "@/server/auth/session";
import { getPrisma } from "@/server/db/prisma";
import { isB2Configured } from "@/server/jarvis/storage/b2-client";
import {
  clearChatMessages,
  getRecentChatMessages,
  handleTestChatSubmission,
} from "@/server/jarvis/chat-service";
import {
  addMemoryEntry,
  listMemoryEntries,
  softDeleteMemoryEntry,
  updateMemoryEntry,
} from "@/server/jarvis/memory-repository";
import {
  generateMetaPromptProposal,
  getActivePersona,
  getPersonaHistory,
  rollbackPersonaVersion,
  saveNewPersonaVersion,
} from "@/server/jarvis/persona-repository";
import { getUserProfileSnapshot } from "@/server/jarvis/profile-repository";
import { redactSecrets } from "@/server/jarvis/redaction";
import { listPendingProposals } from "@/server/jarvis/proposal-repository";
import {
  addMemorySchema,
  deleteMemorySchema,
  proposePromptMutationSchema,
  rollbackPersonaVersionSchema,
  savePersonaVersionSchema,
  sendChatMessageSchema,
  updateMemorySchema,
} from "@/server/validators/jarvis.schema";

/**
 * Latest training artifact plus B2 readiness. Kept off the client bundle:
 * Prisma and the B2 client are Node-only.
 */
async function loadBrainVaultStatus() {
  const prisma = getPrisma();
  const [latestArtifact, b2Configured] = await Promise.all([
    prisma.trainingArtifact
      .findFirst({
        where: { isLatest: true },
        orderBy: { version: "desc" },
      })
      .catch(() => null),
    isB2Configured().catch(() => false),
  ]);

  return {
    trainingArtifact: latestArtifact
      ? {
          id: latestArtifact.id,
          version: latestArtifact.version,
          dossierB2Key: latestArtifact.dossierB2Key,
          sftB2Key: latestArtifact.sftB2Key,
          dpoB2Key: latestArtifact.dpoB2Key,
          dossierTokenCount: latestArtifact.dossierTokenCount,
          sftExampleCount: latestArtifact.sftExampleCount,
          dpoPairCount: latestArtifact.dpoPairCount,
          dossierText: latestArtifact.dossierText,
          createdAt: latestArtifact.createdAt.toISOString(),
        }
      : null,
    b2Configured,
  };
}

/**
 * Loads all initial state required by the /admin/brain dashboard.
 */
export async function getBrainInitialDataAction() {
  await navigation();
  const session = await getSessionFromCookies();
  if (!session) {
    return { success: false as const, error: "UNAUTHORIZED" };
  }

  try {
    const [activePersona, personaHistory, memories, messages, profile, vault] =
      await Promise.all([
        getActivePersona(),
        getPersonaHistory(),
        listMemoryEntries(),
        getRecentChatMessages(10),
        getUserProfileSnapshot(),
        loadBrainVaultStatus(),
      ]);

    return {
      success: true,
      data: {
        activePersona,
        personaHistory,
        memories,
        messages,
        profile,
        trainingArtifact: vault.trainingArtifact,
        b2Configured: vault.b2Configured,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load brain dashboard data.",
    };
  }
}

/**
 * Generates a prompt diff proposal based on user's plain-English instruction.
 */
export async function proposePromptMutationAction(input: unknown) {
  await requireAdminSession();

  const parsed = proposePromptMutationSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid instruction payload.",
    };
  }

  // Redact secrets even if pasted in the instruction
  const sanitizedInstruction = redactSecrets(parsed.data.instruction);

  try {
    const activePersona = await getActivePersona();
    const proposal = await generateMetaPromptProposal(
      activePersona.systemPrompt,
      sanitizedInstruction,
    );

    return {
      success: true,
      proposal,
      currentPrompt: activePersona.systemPrompt,
      currentVersion: activePersona.version,
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to generate prompt proposal.",
    };
  }
}

/**
 * Saves and activates a new persona version.
 */
export async function savePersonaVersionAction(input: unknown) {
  await requireAdminSession();

  const parsed = savePersonaVersionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid persona version data.",
    };
  }

  const sanitizedPrompt = redactSecrets(parsed.data.systemPrompt);
  const sanitizedSummary = redactSecrets(parsed.data.changeSummary);

  try {
    const newPersona = await saveNewPersonaVersion(
      sanitizedPrompt,
      sanitizedSummary,
    );
    const history = await getPersonaHistory();

    return {
      success: true,
      activePersona: newPersona,
      personaHistory: history,
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to save new persona version.",
    };
  }
}

/**
 * Rolls back to an earlier persona version without deleting history.
 */
export async function rollbackPersonaVersionAction(input: unknown) {
  await requireAdminSession();

  const parsed = rollbackPersonaVersionSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid version specified.",
    };
  }

  try {
    const activated = await rollbackPersonaVersion(parsed.data.version);
    const history = await getPersonaHistory();

    return {
      success: true,
      activePersona: activated,
      personaHistory: history,
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to rollback persona version.",
    };
  }
}

/**
 * Retrieves memory items with optional category or text search filtering.
 */
export async function fetchMemoriesAction(category?: string, search?: string) {
  await requireAdminSession();

  try {
    const memories = await listMemoryEntries({ category, search });
    return { success: true, memories };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to fetch memory entries.",
    };
  }
}

/**
 * Adds a new knowledge memory entry with vector embedding generation.
 */
export async function addMemoryAction(input: unknown) {
  await requireAdminSession();

  const parsed = addMemorySchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error: parsed.error.issues[0]?.message ?? "Invalid memory payload.",
    };
  }

  const sanitizedContent = redactSecrets(parsed.data.content);

  try {
    const item = await addMemoryEntry(sanitizedContent, parsed.data.category);
    const memories = await listMemoryEntries();

    return { success: true, item, memories };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to create knowledge memory entry.",
    };
  }
}

/**
 * Updates an existing memory entry, re-embedding first to avoid drift.
 */
export async function updateMemoryAction(input: unknown) {
  await requireAdminSession();

  const parsed = updateMemorySchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error:
        parsed.error.issues[0]?.message ?? "Invalid memory update payload.",
    };
  }

  const sanitizedContent = redactSecrets(parsed.data.content);

  try {
    await updateMemoryEntry(
      parsed.data.id,
      sanitizedContent,
      parsed.data.category,
    );
    const memories = await listMemoryEntries();

    return { success: true, memories };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to update memory entry.",
    };
  }
}

/**
 * Soft-deletes a memory entry by setting isActive = false.
 */
export async function deleteMemoryAction(input: unknown) {
  await requireAdminSession();

  const parsed = deleteMemorySchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false,
      error:
        parsed.error.issues[0]?.message ?? "Invalid memory deletion payload.",
    };
  }

  try {
    await softDeleteMemoryEntry(parsed.data.id);
    const memories = await listMemoryEntries();

    return { success: true, memories };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to delete memory entry.",
    };
  }
}

/**
 * Submits a test message to JARVIS, invokes reasoning tier, and runs inline fact extraction.
 */
export async function sendTestChatMessageAction(input: unknown) {
  await requireAdminSession();

  const parsed = sendChatMessageSchema.safeParse(input);
  if (!parsed.success) {
    return {
      success: false as const,
      error: parsed.error.issues[0]?.message ?? "Invalid message content.",
    };
  }

  const sanitizedMessage = redactSecrets(parsed.data.message);

  try {
    const result = await handleTestChatSubmission(sanitizedMessage);
    const [updatedMessages, updatedMemories, updatedProposals] =
      await Promise.all([
        getRecentChatMessages(10),
        listMemoryEntries(),
        listPendingProposals(),
      ]);

    return {
      success: true as const,
      result,
      messages: updatedMessages,
      memories: updatedMemories,
      proposals: updatedProposals,
      mutatedDomains: result.mutatedDomains ?? [],
      ...(result.financeSummary ? { finance: result.financeSummary } : {}),
    };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Test chat processing encountered an error.",
    };
  }
}

/**
 * Reloads only the live UserProfileSnapshot for Brain client state refreshes.
 */
export async function getUserProfileSnapshotAction() {
  await requireAdminSession();

  try {
    const profile = await getUserProfileSnapshot();
    return { success: true as const, profile };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error ? error.message : "Failed to load user profile.",
    };
  }
}

/**
 * Clears the test chat conversation history.
 */
export async function clearTestChatAction() {
  await requireAdminSession();

  try {
    await clearChatMessages();
    return { success: true };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to clear chat messages.",
    };
  }
}
