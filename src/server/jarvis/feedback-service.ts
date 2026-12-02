/**
 * @file feedback-service.ts
 * @description Layer 3 Continual Adaptation: Explicit AgentFeedback persistence, Redis hot caching
 *              of recent negative corrections per specialist agent, and prompt formatting helpers
 *              for `[LEARNED OPERATING RULES]` and `[RECENT USER CORRECTIONS — DO NOT REPEAT]`.
 *
 * @responsibilities
 * - Persist explicit thumbs-up (1) and thumbs-down (-1) + plain-English corrections to `AgentFeedback`.
 * - Cache recent negative corrections per agent in Upstash Redis (`jarvis:hot:feedback:<agentName>`).
 * - Provide resilient prompt-block formatters injected by `executeSpecialistNode`.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ./circuit-breaker: getUpstashRedisClient
 * - ./persona-rules-repository: PersonaRuleRecord
 *
 * @usedBy
 * - src/app/api/admin/feedback/route.ts
 * - src/server/jarvis/graph/agents/shared.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "./circuit-breaker";

export const VALID_FEEDBACK_AGENTS = [
  "OpsAgent",
  "FinanceAgent",
  "VoiceAgent",
  "ResearchAgent",
  "StrategyAgent",
] as const;

export type FeedbackAgentName = (typeof VALID_FEEDBACK_AGENTS)[number];

export interface AgentCorrectionEntry {
  id: string;
  agentName: string;
  correction: string;
  createdAt: string;
}

export interface LearnedRuleSummary {
  id: string;
  ruleText: string;
  scope: string;
}

const FEEDBACK_CACHE_TTL_SECONDS = 600;

export function feedbackHotCacheKey(agentName: string): string {
  return `jarvis:hot:feedback:${agentName}`;
}

export async function invalidateAgentFeedbackCache(
  agentName: string,
): Promise<void> {
  const redis = await getUpstashRedisClient().catch(() => null);
  if (!redis) return;
  await redis.del(feedbackHotCacheKey(agentName)).catch(() => {});
}

export async function submitAgentFeedback(
  input: {
    messageId: string;
    agentName: string;
    rating: 1 | -1;
    correction?: string | null;
  },
  prismaOverride?: unknown,
) {
  const prisma = (prismaOverride ?? getPrisma()) as ReturnType<
    typeof getPrisma
  >;
  const cleanCorrection = input.correction?.trim() || null;

  const created = await prisma.agentFeedback.create({
    data: {
      messageId: input.messageId,
      agentName: input.agentName,
      rating: input.rating,
      correction: cleanCorrection,
    },
  });

  if (input.rating === -1 && cleanCorrection) {
    await invalidateAgentFeedbackCache(input.agentName).catch(() => {});
  }

  return created;
}

export async function getRecentNegativeFeedback(
  agentName: string,
  limit = 4,
  prismaOverride?: unknown,
): Promise<AgentCorrectionEntry[]> {
  if (!agentName) return [];

  const redis = prismaOverride
    ? null
    : await getUpstashRedisClient().catch(() => null);

  if (redis) {
    try {
      const cached = await redis.get<AgentCorrectionEntry[]>(
        feedbackHotCacheKey(agentName),
      );
      if (Array.isArray(cached)) {
        return cached.slice(0, limit);
      }
    } catch {
      // Fall through to Postgres
    }
  }

  type FeedbackPrisma = {
    agentFeedback?: {
      findMany(args: unknown): Promise<
        Array<{
          id: string;
          agentName: string;
          correction: string | null;
          createdAt: Date;
        }>
      >;
    };
  };

  let prisma: FeedbackPrisma | null = null;

  try {
    prisma = (prismaOverride ?? getPrisma()) as unknown as FeedbackPrisma;
  } catch {
    return [];
  }

  if (!prisma?.agentFeedback?.findMany) {
    return [];
  }

  const rows = await prisma.agentFeedback.findMany({
    where: {
      agentName,
      rating: -1,
      correction: { not: null },
    },
    orderBy: { createdAt: "desc" },
    take: limit,
  });

  const formatted: AgentCorrectionEntry[] = rows
    .filter((r) => Boolean(r.correction?.trim()))
    .map((r) => ({
      id: r.id,
      agentName: r.agentName,
      correction: r.correction!.trim(),
      createdAt:
        r.createdAt instanceof Date
          ? r.createdAt.toISOString()
          : String(r.createdAt),
    }));

  if (redis) {
    await redis
      .set(feedbackHotCacheKey(agentName), formatted, {
        ex: FEEDBACK_CACHE_TTL_SECONDS,
      })
      .catch(() => {});
  }

  return formatted;
}

export function normalizeSpecialistAgentName(rawName: string): string {
  const lower = rawName.trim().toLowerCase();
  if (lower.includes("ops")) return "OpsAgent";
  if (lower.includes("finance")) return "FinanceAgent";
  if (lower.includes("voice")) return "VoiceAgent";
  if (lower.includes("research")) return "ResearchAgent";
  if (lower.includes("strategy")) return "StrategyAgent";
  if (lower.includes("brain")) return "OpsAgent";
  return rawName;
}

export function scopeMatchesAgent(
  ruleScope: string,
  agentName: string,
): boolean {
  const scope = ruleScope.toLowerCase();
  if (scope === "global") return true;
  const normalized = normalizeSpecialistAgentName(agentName).toLowerCase();
  if (scope === "ops" && normalized === "opsagent") return true;
  if (
    scope === "finance" &&
    (normalized === "financeagent" || normalized === "strategyagent")
  ) {
    return true;
  }
  if (scope === "voice" && normalized === "voiceagent") return true;
  if (
    scope === "jobs" &&
    (normalized === "financeagent" || normalized === "researchagent")
  ) {
    return true;
  }
  if (
    scope === "briefing" &&
    (normalized === "opsagent" || normalized === "voiceagent")
  ) {
    return true;
  }
  return false;
}

export function formatLearnedRulesPromptBlock(
  rules: LearnedRuleSummary[],
  agentName: string,
): string {
  const matching = rules.filter((r) => scopeMatchesAgent(r.scope, agentName));
  if (matching.length === 0) return "";
  return [
    "[LEARNED OPERATING RULES]",
    "Active PersonaRules and User Salutation strictly override all default tone, length, or naming conventions.",
    ...matching.slice(0, 10).map((r) => `- (${r.scope}) ${r.ruleText}`),
  ].join("\n");
}

export function formatNegativeFeedbackPromptBlock(
  agentName: string,
  corrections: AgentCorrectionEntry[],
): string {
  if (corrections.length === 0) return "";
  return [
    `[RECENT USER CORRECTIONS — DO NOT REPEAT (${agentName})]`,
    ...corrections.slice(0, 4).map((c) => `- ${c.correction}`),
  ].join("\n");
}
