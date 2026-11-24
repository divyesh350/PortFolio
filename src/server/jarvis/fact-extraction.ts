/**
 * @file fact-extraction.ts
 * @description Inline fact extraction pipeline for JARVIS test chat interactions.
 *              Detects durable personal facts, constraints, and commitments,
 *              generating embeddings and upserting into KnowledgeEmbedding before response completion.
 *
 * @responsibilities
 * - Distill durable statements from user-assistant conversation turns.
 * - Compare against already-retrieved memory chunks to avoid duplicate facts.
 * - Embed and persist new durable facts directly via memory-repository.
 * - Return list of persisted facts for UI notification.
 *
 * @dependencies
 * - zod: Schema parsing for LLM extraction output
 * - src/server/jarvis/llm-router.ts: Fast tier LLM completion
 * - src/server/jarvis/memory-repository.ts: addMemoryEntry with vector embedding
 * - src/server/jarvis/types.ts: MemoryChunk interface
 *
 * @usedBy
 * - src/server/actions/jarvis.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { z } from "zod";

import { executeLlmCompletion } from "./llm-router";
import { addMemoryEntry } from "./memory-repository";
import type { MemoryChunk } from "./types";

const factItemSchema = z.object({
  content: z.string().min(5),
  category: z
    .enum(["career", "finance", "habit", "venture", "personal"])
    .default("personal"),
});

const extractedFactsSchema = z.object({
  facts: z.array(factItemSchema),
});

/**
 * Extracts and persists new, durable personal facts from a chat exchange inline.
 * Runs on the fast tier before the server action returns.
 *
 * @param userMessage - Latest user query or statement
 * @param assistantReply - The assistant's generated response
 * @param existingMemories - Previously retrieved memory chunks to prevent duplicate ingestion
 * @returns Array of newly persisted fact strings
 */
export async function extractAndSaveFactsInline(
  userMessage: string,
  assistantReply: string,
  existingMemories: MemoryChunk[],
): Promise<string[]> {
  const cleanUserMessage = userMessage.trim();
  if (cleanUserMessage.length < 10) {
    return [];
  }

  const existingMemoryText =
    existingMemories.length > 0
      ? existingMemories.map((m) => `- [${m.category}] ${m.content}`).join("\n")
      : "None";

  const extractionSystemPrompt = `You are the memory distillation engine for JARVIS co-pilot.
Your task is to analyze the conversation turn and determine if the user has shared any NEW, DURABLE personal facts, constraints, decisions, habits, or milestones about Divyesh Bakaraniya.

GUIDELINES:
- Durable facts include:
  * Career milestones, tech stack decisions, MCA coursework updates, job search preferences.
  * Loan balance updates, debt payoff decisions, savings targets, financial limits.
  * Gym routines, workout schedule changes, personal health targets.
  * Mezudion Technologies clients, project deliverables, venture strategy.
- Do NOT extract temporary conversational remarks, generic questions (e.g. "how do I use useEffect"), or facts already captured in EXISTING MEMORY.
- Output MUST be valid JSON adhering to:
{
  "facts": [
    { "content": "Concise declarative fact statement about Divyesh", "category": "career" | "finance" | "habit" | "venture" | "personal" }
  ]
}
If no new durable personal facts were introduced, output: { "facts": [] }`;

  const userTurn = `EXISTING MEMORY:
${existingMemoryText}

LATEST CONVERSATION TURN:
User: ${cleanUserMessage}
Assistant: ${assistantReply.slice(0, 500)}

Extract any NEW durable facts in the required JSON format:`;

  try {
    const result = await executeLlmCompletion({
      tier: "fast",
      messages: [
        { role: "system", content: extractionSystemPrompt },
        { role: "user", content: userTurn },
      ],
      temperature: 0.1,
      responseFormat: { type: "json_object" },
    });

    const parsedJson = JSON.parse(result.content);
    const validated = extractedFactsSchema.safeParse(parsedJson);

    if (!validated.success || validated.data.facts.length === 0) {
      return [];
    }

    const savedFacts: string[] = [];

    for (const fact of validated.data.facts) {
      try {
        await addMemoryEntry(fact.content, fact.category);
        savedFacts.push(`[${fact.category}] ${fact.content}`);
      } catch (err) {
        console.warn(
          "[JARVIS FactExtraction] Failed to embed/save individual fact:",
          fact.content,
          err,
        );
      }
    }

    return savedFacts;
  } catch (err) {
    console.warn(
      "[JARVIS FactExtraction] Inline fact extraction skipped due to router/parsing error:",
      err,
    );
    return [];
  }
}
