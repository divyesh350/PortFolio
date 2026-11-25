/**
 * @file query-rewriter.ts
 * @description Rewrites an agent subtask into a standalone hybrid search query
 *              using Groq 20B structured output (Gemini 4 low fallback when Groq is cooling down).
 *
 * @responsibilities
 * - Turn context-dependent user/subtask phrasing into a standalone retrieval query.
 * - Optionally infer a memory category filter (`career | finance | habit | venture | personal | all`).
 * - Fall back cleanly to the raw trimmed query if no LLM keys are configured or routing fails.
 *
 * @dependencies
 * - @langchain/core/messages: HumanMessage, SystemMessage
 * - zod: Structured output validation
 * - src/server/jarvis/router/model-factory.ts: createRoutedChatModel
 * - src/server/jarvis/types.ts: LlmProviderName
 *
 * @usedBy
 * - src/server/jarvis/graph/agents/brain-agent.ts
 * - src/server/jarvis/graph/agents/strategy-agent.ts
 * - src/server/jarvis/graph/agents/*
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import { createRoutedChatModel } from "../router/model-factory";
import type { LlmProviderName } from "../types";

export const MEMORY_CATEGORY_FILTERS = [
  "all",
  "career",
  "finance",
  "habit",
  "venture",
  "personal",
] as const;

export type MemoryCategoryFilter = (typeof MEMORY_CATEGORY_FILTERS)[number];

const rewrittenQuerySchema = z.object({
  standaloneQuery: z.string().min(2),
  category: z.enum(MEMORY_CATEGORY_FILTERS).default("all"),
});

export interface RewrittenRagQuery {
  standaloneQuery: string;
  category?: Exclude<MemoryCategoryFilter, "all">;
}

/**
 * Rewrites a subtask instruction into a concise standalone search query for Hybrid RAG.
 */
export async function rewriteSubtaskForRag(
  subtask: string,
  options?: {
    recentSummary?: string;
    resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
    rewriteModelFn?: (
      messages: [SystemMessage, HumanMessage],
    ) => Promise<{ standaloneQuery: string; category?: MemoryCategoryFilter }>;
  },
): Promise<RewrittenRagQuery> {
  const cleanSubtask = subtask.trim();
  if (!cleanSubtask) {
    return { standaloneQuery: "" };
  }

  const sys = new SystemMessage(
    `Rewrite the user's subtask into a concise standalone search query (under 18 words) to retrieve personal facts, constraints, history, or decisions from memory. Preserve exact proper nouns, product/venture names (e.g. Mezudion, Fresh Pallet), numbers, and technical keywords. Pick a category filter only when clearly scoped, otherwise "all".`,
  );
  const human = new HumanMessage(
    options?.recentSummary?.trim()
      ? `Recent context: ${options.recentSummary.trim()}\nSubtask: ${cleanSubtask}`
      : `Subtask: ${cleanSubtask}`,
  );

  try {
    let parsed: { standaloneQuery: string; category?: MemoryCategoryFilter };
    if (options?.rewriteModelFn) {
      parsed = await options.rewriteModelFn([sys, human]);
    } else {
      const { model } = await createRoutedChatModel("planner", {
        agentName: "query_rewriter",
        structuredSchema: rewrittenQuerySchema,
        resolvedKeys: options?.resolvedKeys,
        temperature: 0,
      });
      parsed = await model.invoke([sys, human]);
    }

    const standaloneQuery = parsed.standaloneQuery?.trim() || cleanSubtask;
    const category =
      parsed.category && parsed.category !== "all"
        ? parsed.category
        : undefined;

    return { standaloneQuery, category };
  } catch {
    return { standaloneQuery: cleanSubtask };
  }
}
