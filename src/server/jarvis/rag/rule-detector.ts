/**
 * @file rule-detector.ts
 * @description Layer 1 Continual Adaptation: Non-blocking behavioral rule detector running inside
 *              Next.js `after()` after chat and voice turns. Uses Groq 20B (`reasoning_effort: "low"`)
 *              with structured Zod output to capture durable user operating rules (e.g., language,
 *              conciseness, reminder preferences), supersede conflicting rules, and persist `PersonaRule`.
 *
 * @responsibilities
 * - Fast heuristic filter so trivial confirmations skip LLM calls at zero latency/cost.
 * - Extract explicit operating rule + scope (`global | ops | finance | voice | briefing | jobs`).
 * - Detect & supersede conflicting active rules in matching scope inside `prisma.$transaction`.
 * - Invalidate `jarvis:hot:rules:v1` and `jarvis:hot:persona:v1` on mutation.
 *
 * @dependencies
 * - @langchain/core/messages: HumanMessage, SystemMessage
 * - zod: Structured output validation
 * - ../persona-rules-repository: createPersonaRuleWithSupersede, listPersonaRules, PERSONA_RULE_SCOPES
 * - ../router/model-factory: createRoutedChatModel
 * - ../types: LlmProviderName
 *
 * @usedBy
 * - src/app/api/jarvis/chat/route.ts
 * - src/app/api/jarvis/voice-turn/route.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { HumanMessage, SystemMessage } from "@langchain/core/messages";
import { z } from "zod";
import {
  createPersonaRuleWithSupersede,
  listPersonaRules,
  PERSONA_RULE_SCOPES,
  type PersonaRuleRecord,
  type PersonaRuleScope,
} from "../persona-rules-repository";
import { createRoutedChatModel } from "../router/model-factory";
import type { LlmProviderName } from "../types";

const ruleDetectionSchema = z.object({
  detected: z.boolean(),
  ruleText: z.string().trim().max(260).optional(),
  scope: z.enum(PERSONA_RULE_SCOPES).default("global"),
  supersedeRuleIds: z.array(z.string()).default([]),
});

export type RuleDetectionOutput = z.infer<typeof ruleDetectionSchema>;

const RULE_SIGNAL_REGEX =
  /\b(always|never|from now on|stop reminding|don't remind|do not remind|prefer|instead of|reply in|speak in|hindi|gujarati|hinglish|shorter|brief|concise|bullet|inr|rupee|currency|tone|commute|strictly|no emojis)\b/i;

export function looksLikeBehavioralRuleSignal(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 8) return false;
  return RULE_SIGNAL_REGEX.test(clean);
}

export interface DetectRuleDeps {
  sourceMessageId?: string | null;
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
  skipHeuristic?: boolean;
  prismaOverride?: unknown;
  invalidateCachesFn?: () => Promise<void>;
  classifyFn?: (input: {
    userMessage: string;
    assistantReply: string;
    activeRules: Array<{ id: string; scope: string; ruleText: string }>;
  }) => Promise<RuleDetectionOutput>;
}

/**
 * Inspects a completed conversation turn in `after()` and records durable behavioral rules.
 */
export async function detectAndPersistPersonaRule(
  userMessage: string,
  assistantReply: string,
  deps?: DetectRuleDeps,
): Promise<{ savedRule: PersonaRuleRecord | null; supersededCount: number }> {
  const cleanUser = userMessage.trim();
  if (!cleanUser) {
    return { savedRule: null, supersededCount: 0 };
  }

  if (!deps?.skipHeuristic && !looksLikeBehavioralRuleSignal(cleanUser)) {
    return { savedRule: null, supersededCount: 0 };
  }

  const activeRules = await listPersonaRules(
    { activeOnly: true },
    deps?.prismaOverride,
  ).catch(() => []);

  const ruleListText =
    activeRules.length > 0
      ? activeRules
          .slice(0, 20)
          .map((r) => `- [${r.id}] (${r.scope}) ${r.ruleText}`)
          .join("\n")
      : "(none)";

  let detectedResult: RuleDetectionOutput;
  try {
    if (deps?.classifyFn) {
      detectedResult = await deps.classifyFn({
        userMessage: cleanUser,
        assistantReply: assistantReply.trim(),
        activeRules: activeRules.map((r) => ({
          id: r.id,
          scope: r.scope,
          ruleText: r.ruleText,
        })),
      });
    } else {
      const { model } = await createRoutedChatModel("planner", {
        agentName: "rule_detector",
        structuredSchema: ruleDetectionSchema,
        resolvedKeys: deps?.resolvedKeys,
        temperature: 0,
      });

      const sys = new SystemMessage(
        `You detect ONLY explicit, durable user behavioral/formatting/communication preferences or standing operating instructions ("Always reply concisely", "Answer in Hindi during commute", "Stop reminding me about X"). Do NOT record one-off tasks, facts, or questions.
If a new preference contradicts any existing active rule ID below, include those IDs in supersedeRuleIds.
Choose scope: global | ops | finance | voice | briefing | jobs.

Existing active rules:
${ruleListText}`,
      );
      const human = new HumanMessage(
        `User message: ${cleanUser}\nAssistant reply: ${assistantReply.slice(0, 400)}`,
      );
      detectedResult = await model.invoke([sys, human]);
    }
  } catch (err) {
    console.warn("[RuleDetector] Detection skipped:", err);
    return { savedRule: null, supersededCount: 0 };
  }

  const cleanRuleText = detectedResult.ruleText?.trim();
  if (!detectedResult.detected || !cleanRuleText) {
    return { savedRule: null, supersededCount: 0 };
  }

  const duplicateExists = activeRules.some(
    (r) =>
      r.ruleText.trim().toLowerCase() === cleanRuleText.toLowerCase() &&
      r.scope === detectedResult.scope,
  );
  if (duplicateExists) {
    return { savedRule: null, supersededCount: 0 };
  }

  const validActiveIds = new Set(activeRules.map((r) => r.id));
  const toSupersede = detectedResult.supersedeRuleIds.filter((id) =>
    validActiveIds.has(id),
  );

  const savedRule = await createPersonaRuleWithSupersede(
    {
      ruleText: cleanRuleText,
      scope: detectedResult.scope as PersonaRuleScope,
      sourceMessageId: deps?.sourceMessageId ?? null,
      supersededRuleIds: toSupersede,
    },
    deps?.prismaOverride,
  );

  if (deps?.invalidateCachesFn) {
    await deps.invalidateCachesFn().catch(() => {});
  } else {
    const { invalidatePersonaHotCache, invalidateRulesHotCache } =
      await import("../hot-cache");
    await Promise.all([
      invalidateRulesHotCache(),
      invalidatePersonaHotCache(),
    ]).catch(() => {});
  }

  return {
    savedRule,
    supersededCount: toSupersede.length,
  };
}
