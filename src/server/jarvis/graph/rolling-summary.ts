/**
 * @file rolling-summary.ts
 * @description Maintains a compact ~300-token Redis rolling summary of the last 4 JARVIS turns
 *              so specialist agents stay lean without re-reading the full transcript.
 *
 * @responsibilities
 * - Load `jarvis:rolling:summary:v1` from Upstash Redis (falling back to recent DB turns).
 * - Refresh the summary inside Next.js `after()` using Groq 20B (or compact deterministic truncation).
 *
 * @dependencies
 * - @langchain/core/messages: HumanMessage, SystemMessage
 * - src/server/db/prisma.ts: Prisma client fallback
 * - src/server/jarvis/circuit-breaker.ts: getUpstashRedisClient
 * - src/server/jarvis/redaction.ts: redactSecrets
 * - src/server/jarvis/router/model-factory.ts: createRoutedChatModel
 *
 * @usedBy
 * - src/server/jarvis/graph/workflow.ts
 * - src/server/jarvis/chat-service.ts
 * - src/app/api/jarvis/chat/route.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "../circuit-breaker";
import { redactSecrets } from "../redaction";
import { createRoutedChatModel } from "../router/model-factory";
import type { LlmProviderName } from "../types";

export const JARVIS_ROLLING_SUMMARY_KEY = "jarvis:rolling:summary:v1";
const ROLLING_SUMMARY_TTL_SECONDS = 7 * 24 * 60 * 60;
export const MAX_ROLLING_SUMMARY_CHARS = 1200; // ~300 tokens

export function buildCompactFallbackSummary(
  turns: Array<{ role: string; content: string }>,
): string {
  const lines = turns.slice(-4).map((t) => {
    const clean = redactSecrets(t.content).replace(/\s+/g, " ").trim();
    const capped = clean.length > 220 ? `${clean.slice(0, 217)}...` : clean;
    return `${t.role === "user" ? "User" : "JARVIS"}: ${capped}`;
  });
  const combined = lines.join("\n");
  return combined.length > MAX_ROLLING_SUMMARY_CHARS
    ? combined.slice(-MAX_ROLLING_SUMMARY_CHARS)
    : combined;
}

/**
 * Loads the compact rolling summary from Redis, falling back to the last 4 DB messages.
 */
export async function loadRollingSummary(options?: {
  recentMessages?: Array<{ role: string; content: string }>;
  /** Set true when the turn's single Redis MGET already queried `jarvis:rolling:summary:v1`. */
  skipRedis?: boolean;
}): Promise<string> {
  if (!options?.skipRedis) {
    try {
      const redis = await getUpstashRedisClient();
      if (redis) {
        const cached = await redis.get<string>(JARVIS_ROLLING_SUMMARY_KEY);
        if (typeof cached === "string" && cached.trim().length > 0) {
          return cached.trim().slice(0, MAX_ROLLING_SUMMARY_CHARS);
        }
      }
    } catch {
      // Non-fatal fallback to DB turns
    }
  }

  if (options?.recentMessages && options.recentMessages.length > 0) {
    return buildCompactFallbackSummary(options.recentMessages);
  }

  try {
    const prisma = getPrisma();
    const recent = await prisma.jarvisMessage.findMany({
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      take: 4,
      select: { role: true, content: true },
    });
    return buildCompactFallbackSummary(recent.reverse());
  } catch {
    return "";
  }
}

/**
 * Refreshes the ~300-token rolling summary in Redis during Next.js `after()`.
 */
export async function refreshRollingSummaryInAfter(
  userInput: string,
  assistantReply: string,
  options?: {
    resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
    /** Read-tool excerpt to preserve lists (search hits, calendar events). */
    readToolExcerpt?: string;
  },
): Promise<void> {
  const cleanUser = redactSecrets(userInput).trim();
  const cleanReply = redactSecrets(assistantReply).trim();
  if (!cleanUser && !cleanReply) return;

  try {
    const redis = await getUpstashRedisClient();
    const prior = redis
      ? ((await redis.get<string>(JARVIS_ROLLING_SUMMARY_KEY)) ?? "")
      : "";

    let nextSummary = "";
    try {
      const { model } = await createRoutedChatModel("planner", {
        agentName: "rolling_summary",
        resolvedKeys: options?.resolvedKeys,
        temperature: 0.1,
        maxTokens: 320,
      });
      const res = await model.invoke([
        new SystemMessage(
          `Summarize the last 4 conversation turns into a crisp factual memory brief (max 250 words / ~300 tokens). Keep decisions, active numbers, commitments, pending items, open context, and any web search hit lists or calendar event titles/times from tool excerpts. No preamble.`,
        ),
        new HumanMessage(
          `Previous summary:\n${prior || "None"}\n\nLatest turn:\nUser: ${cleanUser}\nJARVIS: ${cleanReply.slice(0, 600)}${
            options?.readToolExcerpt?.trim()
              ? `\n\nTool results to retain in summary (names, events, URLs):\n${options.readToolExcerpt.trim().slice(0, 900)}`
              : ""
          }`,
        ),
      ]);
      const rawContent =
        typeof res.content === "string" ? res.content.trim() : "";
      nextSummary = rawContent.slice(0, MAX_ROLLING_SUMMARY_CHARS);
    } catch {
      nextSummary = buildCompactFallbackSummary([
        ...(prior ? [{ role: "assistant", content: prior }] : []),
        { role: "user", content: cleanUser },
        { role: "assistant", content: cleanReply },
      ]);
    }

    if (redis && nextSummary) {
      await redis.set(JARVIS_ROLLING_SUMMARY_KEY, nextSummary, {
        ex: ROLLING_SUMMARY_TTL_SECONDS,
      });
    }
  } catch {
    // Non-fatal in after()
  }
}
