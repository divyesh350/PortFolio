/**
 * @file router-config.ts
 * @description Centralized routing table and model configurations for JARVIS.
 *              Contains provider endpoints, free-tier model candidates by tier,
 *              and locked embedding configuration in a single location.
 *
 * @responsibilities
 * - Define candidate order for "fast" and "reasoning" tiers.
 * - Map provider base URLs and API key environment variable names.
 * - Lock embedding configuration to gemini-embedding-2 at 768 dimensions.
 *
 * @dependencies
 * - src/server/jarvis/types.ts
 *
 * @usedBy
 * - src/server/jarvis/llm-router.ts
 * - src/server/jarvis/embedding.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import type { LlmCandidate, LlmProviderName, LlmTier } from "./types";

export type ModelPreferences = Partial<
  Record<LlmProviderName, { fast?: string; reasoning?: string }>
>;

export const PROVIDER_ENDPOINTS = {
  groq: {
    baseURL: "https://api.groq.com/openai/v1",
    apiKeyEnv: "GROQ_API_KEY",
  },
  gemini: {
    baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/",
    apiKeyEnv: "GEMINI_API_KEY",
  },
  mistral: {
    baseURL: "https://api.mistral.ai/openai/v1",
    apiKeyEnv: "MISTRAL_API_KEY",
  },
  openrouter: {
    baseURL: "https://openrouter.ai/api/v1",
    apiKeyEnv: "OPENROUTER_API_KEY",
  },
} as const;

export type RoutedProvider = keyof typeof PROVIDER_ENDPOINTS;

/** Admin-selectable model ids per provider and tier (embeddings / Whisper / Murf unchanged). */
export const ALLOWED_PROVIDER_MODELS: Record<
  RoutedProvider,
  { fast: readonly string[]; reasoning: readonly string[] }
> = {
  groq: {
    fast: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
    reasoning: ["openai/gpt-oss-20b", "openai/gpt-oss-120b"],
  },
  gemini: {
    fast: ["gemini-3.5-flash-lite", "gemini-3.8-flash"],
    reasoning: ["gemini-3.5-flash-lite", "gemini-3.8-flash"],
  },
  mistral: {
    fast: ["mistral-small-2603"],
    reasoning: ["mistral-small-2603"],
  },
  openrouter: {
    fast: ["openrouter/free"],
    reasoning: ["openrouter/free"],
  },
};

/**
 * HTTP URL used for admin Overview live probes (GET /models where supported).
 * Mistral's OpenAI-compatible base exposes chat but not GET /models — use native API.
 */
export function getModelsProbeUrl(provider: RoutedProvider): string {
  if (provider === "mistral") {
    return "https://api.mistral.ai/v1/models";
  }
  const base = PROVIDER_ENDPOINTS[provider].baseURL.replace(/\/$/, "");
  return `${base}/models`;
}

export const TIER_ROUTES: Record<LlmTier, LlmCandidate[]> = {
  /**
   * Fast tier: Used for latency-sensitive tasks, utility prompts, and fast responses.
   * Priority: Groq openai/gpt-oss-20b -> Gemini gemini-3.5-flash-lite -> Mistral mistral-small-2603 -> OpenRouter openrouter/free
   */
  fast: [
    {
      provider: "groq",
      model: "openai/gpt-oss-20b",
      baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.groq.apiKeyEnv,
    },
    {
      provider: "gemini",
      model: "gemini-3.5-flash-lite",
      baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.gemini.apiKeyEnv,
    },
    {
      provider: "mistral",
      model: "mistral-small-2603",
      baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.mistral.apiKeyEnv,
    },
    {
      provider: "openrouter",
      model: "openrouter/free",
      baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.openrouter.apiKeyEnv,
    },
  ],

  /**
   * Reasoning and meta-prompt tier: Used for strategic reasoning, prompt diff synthesis,
   * and nuanced knowledge analysis.
   * Priority: Gemini gemini-3.8-flash -> Groq openai/gpt-oss-120b -> Mistral mistral-small-2603 -> OpenRouter openrouter/free
   */
  reasoning: [
    {
      provider: "gemini",
      model: "gemini-3.8-flash",
      baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.gemini.apiKeyEnv,
    },
    {
      provider: "groq",
      model: "openai/gpt-oss-120b",
      baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.groq.apiKeyEnv,
    },
    {
      provider: "mistral",
      model: "mistral-small-2603",
      baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.mistral.apiKeyEnv,
    },
    {
      provider: "openrouter",
      model: "openrouter/free",
      baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      apiKeyEnv: PROVIDER_ENDPOINTS.openrouter.apiKeyEnv,
    },
  ],
};

/**
 * Locked embedding configuration: Gemini gemini-embedding-2 at 768 dimensions.
 * No fallback permitted to guarantee a uniform vector space for cosine distance.
 */
export function getRouterDefaultModel(
  provider: LlmProviderName,
  tier: LlmTier,
): string {
  return TIER_ROUTES[tier].find((c) => c.provider === provider)?.model ?? "";
}

/**
 * Applies saved admin model preferences onto the static tier route table without
 * changing provider order, endpoints, or failover semantics.
 */
export function resolveTierCandidates(
  tier: LlmTier,
  preferences?: ModelPreferences | null,
): LlmCandidate[] {
  const base = TIER_ROUTES[tier];
  if (!preferences) return [...base];

  return base.map((candidate) => {
    const override = preferences[candidate.provider]?.[tier];
    if (!override) return candidate;

    const allowed =
      ALLOWED_PROVIDER_MODELS[candidate.provider as RoutedProvider]?.[tier];
    if (!allowed?.includes(override)) return candidate;

    return { ...candidate, model: override };
  });
}

export const LOCKED_EMBEDDING_CONFIG = {
  provider: "gemini" as const,
  model: "gemini-embedding-2",
  dimensions: 768,
  endpoint:
    "https://generativelanguage.googleapis.com/v1beta/models/gemini-embedding-2:embedContent",
  apiKeyEnv: "GEMINI_API_KEY",
} as const;
