/**
 * @file gemini-hydrogen.ts
 * @description Pinned Gemini 4 model identifier and thinking-level mapping for
 *              `@langchain/google-genai`. Avoids live-turn model discovery while
 *              exposing an explicit one-off model probe helper for diagnostics.
 *
 * @responsibilities
 * - Pin the active Gemini 4 model id (`gemini-4-hydrogen`, verified with Free Tier & xhigh).
 * - Map logical thinking levels (`low | medium | high | xhigh`) cleanly to Gemini `thinkingConfig.thinkingLevel`.
 * - Fall back `xhigh` -> `HIGH` whenever a target model is `gemini-4-argon` (non-xhigh).
 * - Provide a standalone `probeGemini4ModelsOnce` helper for offline/CLI checks (never run on live turns).
 *
 * @dependencies
 * - @langchain/google-genai: GoogleGenerativeAIThinkingLevel
 * - src/server/jarvis/router-config.ts: PROVIDER_ENDPOINTS
 *
 * @usedBy
 * - src/server/jarvis/router/model-factory.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { PROVIDER_ENDPOINTS } from "../router-config";

export type ThinkingLevel = "low" | "medium" | "high" | "xhigh";
export type GeminiThinkingLevelValue = "LOW" | "MEDIUM" | "HIGH" | "XHIGH";

export const GEMINI_4_HYDROGEN_MODEL = "gemini-4-hydrogen";
export const GEMINI_4_ARGON_MODEL = "gemini-4-argon";

/**
 * Google AI Studio docs (Nov 2026) publish `gemini-4-hydrogen` (Free Tier +
 * `LOW | MEDIUM | HIGH | XHIGH`) and `gemini-4-argon` (paid-only + `LOW | MEDIUM | HIGH`).
 * Pinned statically here so live chat turns never spend a round-trip probing `/models`.
 */
export const GEMINI_4_PINNED_MODEL = GEMINI_4_HYDROGEN_MODEL;

export function supportsXHighThinking(modelId: string): boolean {
  return modelId.includes("hydrogen") || modelId.includes("neon");
}

/**
 * Converts a logical thinking level to Gemini `thinkingConfig.thinkingLevel`.
 * Maps `xhigh` -> `HIGH` when targeting `gemini-4-argon`.
 */
export function resolveGeminiThinkingLevel(
  modelId: string,
  level: ThinkingLevel,
): GeminiThinkingLevelValue {
  switch (level) {
    case "low":
      return "LOW";
    case "medium":
      return "MEDIUM";
    case "high":
      return "HIGH";
    case "xhigh":
      return supportsXHighThinking(modelId) ? "XHIGH" : "HIGH";
  }
}

export interface Gemini4ProbeResult {
  pinnedModel: string;
  hasHydrogen: boolean;
  hasArgon: boolean;
  availableModels: string[];
}

/**
 * One-off diagnostic probe against `GET /v1beta/openai/models`.
 * Never invoked during live user turns.
 */
export async function probeGemini4ModelsOnce(
  apiKey: string,
  fetchImpl: typeof fetch = fetch,
): Promise<Gemini4ProbeResult> {
  const base = PROVIDER_ENDPOINTS.gemini.baseURL.replace(/\/$/, "");
  const res = await fetchImpl(`${base}/models`, {
    method: "GET",
    headers: { Authorization: `Bearer ${apiKey}` },
  });

  if (!res.ok) {
    throw new Error(`Gemini models probe failed with HTTP ${res.status}`);
  }

  const payload = (await res.json()) as {
    data?: Array<{ id?: string }>;
    models?: Array<{ id?: string; name?: string }>;
  };
  const ids = [
    ...(payload.data ?? []).map((m) => m.id),
    ...(payload.models ?? []).map((m) => m.id ?? m.name),
  ]
    .filter((id): id is string => typeof id === "string" && id.length > 0)
    .map((id) => id.replace(/^models\//, ""));

  const hasHydrogen = ids.some((id) => id === GEMINI_4_HYDROGEN_MODEL);
  const hasArgon = ids.some((id) => id === GEMINI_4_ARGON_MODEL);
  const pinnedModel = hasHydrogen
    ? GEMINI_4_HYDROGEN_MODEL
    : hasArgon
      ? GEMINI_4_ARGON_MODEL
      : GEMINI_4_PINNED_MODEL;

  return {
    pinnedModel,
    hasHydrogen,
    hasArgon,
    availableModels: ids,
  };
}
