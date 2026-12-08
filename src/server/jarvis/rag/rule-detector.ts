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
import { resolveAssistantName } from "../default-persona";
import {
  type OptionalJarvisSettingsPrismaClient,
  updatePreferredAddress,
} from "../voice-settings-repository";

const ruleDetectionSchema = z.object({
  detected: z.boolean(),
  ruleText: z.string().trim().max(260).optional(),
  scope: z.enum(PERSONA_RULE_SCOPES).default("global"),
  supersedeRuleIds: z.array(z.string()).default([]),
  preferredAddress: z.string().trim().max(40).nullable().optional(),
});

export type RuleDetectionOutput = z.infer<typeof ruleDetectionSchema>;

const RULE_SIGNAL_REGEX =
  /\b(always|never|from now on|stop reminding|don't remind|do not remind|prefer|instead of|reply in|speak in|call me|address me|refer to me|preferred name|hindi|gujarati|hinglish|shorter|brief|concise|bullet|inr|rupee|currency|tone|commute|strictly|no emojis)\b/i;

const SALUTATION_EXTRACT_RE =
  /(?:call\s+me|address\s+me\s+as|refer\s+to\s+me\s+as|preferred\s+name\s+is)\s+["']?([A-Za-z][A-Za-z0-9 .'-]{0,30})["']?/i;

const SALUTATION_STOP_SPLIT_RE =
  /\s+(?:instead|when|during|from\s+now\s+on|please|every|in\s+chat|on\s+voice|on\s+telegram|and\s+always|because)\b/i;

/**
 * Extracts a clean user salutation preference (e.g. "Boss", "Sir") when explicitly stated.
 */
export function extractPreferredAddressFromText(
  text: string,
  assistantName?: string | null,
): string | null {
  const match = text.match(SALUTATION_EXTRACT_RE);
  if (!match?.[1]) return null;
  let candidate = match[1].split(SALUTATION_STOP_SPLIT_RE)[0] ?? match[1];
  candidate = candidate.replace(/[.,!?;:"']+$/g, "").trim();
  if (!candidate || candidate.length > 40) return null;
  const lower = candidate.toLowerCase();
  const resolvedAssistant = assistantName?.trim().toLowerCase();
  if (
    lower === "jarvis" ||
    (resolvedAssistant && lower === resolvedAssistant) ||
    lower === "back" ||
    lower === "later"
  ) {
    return null;
  }
  return candidate;
}

export function looksLikeBehavioralRuleSignal(text: string): boolean {
  const clean = text.trim();
  if (clean.length < 8) return false;
  return RULE_SIGNAL_REGEX.test(clean);
}

export interface DetectRuleDeps {
  sourceMessageId?: string | null;
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
  assistantName?: string | null;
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
): Promise<{
  savedRule: PersonaRuleRecord | null;
  supersededCount: number;
  preferredAddress?: string | null;
}> {
  const cleanUser = userMessage.trim();
  if (!cleanUser) {
    return { savedRule: null, supersededCount: 0, preferredAddress: null };
  }

  if (!deps?.skipHeuristic && !looksLikeBehavioralRuleSignal(cleanUser)) {
    return { savedRule: null, supersededCount: 0, preferredAddress: null };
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

      const assistantLabel = resolveAssistantName(deps?.assistantName);
      const sys = new SystemMessage(
        `You detect ONLY explicit, durable user behavioral/formatting/communication preferences or standing operating instructions ("Always reply concisely", "Answer in Hindi during commute", "Stop reminding me about X", "Call me Boss"). Do NOT record one-off tasks, facts, or questions.
If the user explicitly states how ${assistantLabel} should address them (e.g. "Call me Boss", "Address me as Sir"), set preferredAddress to that short name/title (<= 40 chars) AND record a global PersonaRule.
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
    return { savedRule: null, supersededCount: 0, preferredAddress: null };
  }

  const resolvedAddress =
    detectedResult.preferredAddress?.trim() ||
    extractPreferredAddressFromText(cleanUser, deps?.assistantName);
  let addressPersisted = false;
  if (resolvedAddress) {
    const canPersistSettings =
      !deps?.prismaOverride ||
      (typeof deps.prismaOverride === "object" &&
        deps.prismaOverride !== null &&
        "jarvisSettings" in deps.prismaOverride);
    if (canPersistSettings) {
      await updatePreferredAddress(
        resolvedAddress,
        deps?.prismaOverride as OptionalJarvisSettingsPrismaClient | undefined,
      ).catch(() => {});
      addressPersisted = true;
    }
  }

  const cleanRuleText = detectedResult.ruleText?.trim();
  let savedRule: PersonaRuleRecord | null = null;
  let supersededCount = 0;

  if (detectedResult.detected && cleanRuleText) {
    const duplicateExists = activeRules.some(
      (r) =>
        r.ruleText.trim().toLowerCase() === cleanRuleText.toLowerCase() &&
        r.scope === detectedResult.scope,
    );
    if (!duplicateExists) {
      const validActiveIds = new Set(activeRules.map((r) => r.id));
      const toSupersede = (detectedResult.supersedeRuleIds ?? []).filter((id) =>
        validActiveIds.has(id),
      );
      savedRule = await createPersonaRuleWithSupersede(
        {
          ruleText: cleanRuleText,
          scope: detectedResult.scope as PersonaRuleScope,
          sourceMessageId: deps?.sourceMessageId ?? null,
          supersededRuleIds: toSupersede,
        },
        deps?.prismaOverride,
      );
      supersededCount = toSupersede.length;
    }
  }

  if (savedRule || addressPersisted) {
    if (deps?.invalidateCachesFn) {
      await deps.invalidateCachesFn().catch(() => {});
    } else {
      const {
        invalidatePersonaHotCache,
        invalidateRulesHotCache,
        invalidateSettingsHotCache,
      } = await import("../hot-cache");
      await Promise.all([
        ...(savedRule
          ? [invalidateRulesHotCache(), invalidatePersonaHotCache()]
          : []),
        ...(addressPersisted ? [invalidateSettingsHotCache()] : []),
      ]).catch(() => {});
    }
  }

  return {
    savedRule,
    supersededCount,
    preferredAddress: resolvedAddress ?? null,
  };
}
