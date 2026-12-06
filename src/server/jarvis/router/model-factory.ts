/**
 * @file model-factory.ts
 * @description Profile-scoped LangChain chat model factory with Redis cooldown
 *              pre-filtering, `.withFallbacks()` chaining, Gemini 4 `thinkingConfig`,
 *              and non-blocking telemetry into `LlmUsageLog` + IST daily Redis counters.
 *
 * @responsibilities
 * - Map specialist agent profiles (`voice`, `ops`, `finance`, `brain`, `research`, `strategy`, `planner`)
 *   to ordered provider/model fallback cascades (non-reasoning Groq LPU primary on `voice`).
 * - Skip missing-key or cooling-down candidates using pre-fetched `cooldownMap` or Redis fallback.
 * - Forward `thinkingConfig.thinkingLevel` exclusively on Google Gemini models (never `reasoning_effort`),
 *   and clamp `openai/gpt-oss-*` candidates to low hidden reasoning effort for tool/JSON speed.
 * - Enforce per-profile `maxTokens` caps and fast-failover `timeoutMs` on latency-sensitive profiles.
 * - Detect HTTP 429/503 errors, set Redis/local cooldowns, and record usage rows + daily counters.
 * - Support injectable model builders and cooldown functions for database-free unit tests.
 *
 * @dependencies
 * - @langchain/core: BaseChatModel, BaseMessage, Runnable, RunnableWithFallbacks
 * - @langchain/google-genai: ChatGoogleGenerativeAI
 * - @langchain/openai: ChatOpenAI
 * - zod: Structured output schema typing
 * - src/server/jarvis/circuit-breaker.ts
 * - src/server/jarvis/provider-secret-service.ts
 * - src/server/jarvis/redaction.ts
 * - src/server/jarvis/router-config.ts
 * - src/server/jarvis/usage-log.ts
 * - src/server/jarvis/router/gemini-hydrogen.ts
 *
 * @usedBy
 * - src/server/jarvis/rag/query-rewriter.ts
 * - src/server/jarvis/rag/ingest-memory.ts
 * - src/server/jarvis/graph/planner.ts
 * - src/server/jarvis/graph/synthesizer.ts
 * - src/server/jarvis/graph/agents/*
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import type { BaseLanguageModelInput } from "@langchain/core/language_models/base";
import type {
  BaseChatModel,
  BindToolsInput,
} from "@langchain/core/language_models/chat_models";
import {
  AIMessage,
  BaseMessage,
  ChatMessage,
  HumanMessage,
  SystemMessage,
  ToolMessage,
} from "@langchain/core/messages";
import {
  Runnable,
  type RunnableConfig,
  type RunnableWithFallbacks,
} from "@langchain/core/runnables";
import { ChatGoogleGenerativeAI } from "@langchain/google-genai";

type GoogleGenerativeAIThinkingLevel = NonNullable<
  NonNullable<
    NonNullable<
      ConstructorParameters<typeof ChatGoogleGenerativeAI>[0]
    >["thinkingConfig"]
  >["thinkingLevel"]
>;
import { ChatOpenAI } from "@langchain/openai";
import type { z } from "zod";
import {
  calculateCooldownSeconds,
  getCooldownKey,
  isCoolingDown,
  isLocallyCoolingDown,
  isLocallySchemaBreakerActive,
  isSchemaBreakerActive,
  setCooldown,
  setSchemaBreaker,
} from "../circuit-breaker";
import {
  type AiProvider,
  resolveProviderKey,
} from "../provider-secret-service";
import { redactSecrets } from "../redaction";
import { PROVIDER_ENDPOINTS } from "../router-config";
import { LlmRouterError, type LlmProviderName } from "../types";
import { classifyErrorKind, recordApiUsage } from "../usage-log";
import {
  GEMINI_4_PINNED_MODEL,
  resolveGeminiThinkingLevel,
  type ThinkingLevel,
} from "./gemini-hydrogen";
import {
  estimateRequestTokens,
  evaluateCandidateQuota,
  rankBalancedCandidates,
  recordModelQuotaUsage,
  type RotationReason,
} from "./quota-rotator";
import {
  buildCompactSchemaInstruction,
  computeToolSetHash,
  extractToolNames,
  isResponseFormatSchemaError,
  isRuntimeToolCallMismatch,
  normalizeStructuredSchemaForProvider,
  normalizeToolsForProvider,
  parseSchemaErrorAttribution,
} from "./tool-schema-normalizer";

export type AgentModelProfile =
  "voice" | "ops" | "finance" | "brain" | "research" | "strategy" | "planner";

export interface RoutedCandidateSpec {
  provider: LlmProviderName;
  model: string;
  baseURL: string;
  thinkingLevel?: ThinkingLevel;
  modelKwargs?: Record<string, unknown>;
}

export interface RoutedInvocationMeta {
  profile: AgentModelProfile;
  agentName: string;
  provider: LlmProviderName;
  model: string;
  thinkingLevel?: ThinkingLevel;
  rotationReason?: RotationReason;
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  latencyMs: number;
}

/**
 * Editable free-tier soft daily request caps per provider (IST day).
 * Providers without a confirmed static RPD ceiling are `null` (cooldown-only).
 */
export const PROVIDER_SOFT_DAILY_CAPS: Record<LlmProviderName, number | null> =
  {
    groq: 1000, // Groq Free Plan: 1,000 RPD for openai/gpt-oss-20b & 120b
    gemini: null, // Dynamic project/model quota; handled via 429 cooldowns
    mistral: null, // Experiment tier uses 1 RPS limit without a published RPD cap
    openrouter: 50, // Standard :free tier (< $10 lifetime credits): 50 RPD
  };

const OPENROUTER_GEMMA4_FREE = "google/gemma-4-31b-it:free";
const OPENROUTER_NEMOTRON_FREE = "nvidia/nemotron-3-ultra-550b-a55b:free";
const OPENROUTER_AUTO_FREE = "openrouter/free";
const GEMINI_2_5_FLASH = "gemini-2.5-flash";
const GEMINI_2_5_FLASH_LITE = "gemini-2.5-flash-lite";
const MISTRAL_SMALL_4 = "mistral-small-2603";
const GROQ_QWEN_3_8_27B = "qwen/qwen3.8-27b";
const GROQ_LLAMA_3_1_8B = "llama-3.1-8b-instant";
const GROQ_20B = "openai/gpt-oss-20b";
const GROQ_120B = "openai/gpt-oss-120b";

/**
 * Non-preview fallback models safe for read-only/chat turns when preview
 * gemini-4-hydrogen is temporarily unavailable (HTTP 503) or rate-limited.
 */
const READ_ONLY_STABLE_FALLBACKS: readonly RoutedCandidateSpec[] = [
  {
    provider: "gemini",
    model: GEMINI_2_5_FLASH,
    baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
  },
  {
    provider: "gemini",
    model: GEMINI_2_5_FLASH_LITE,
    baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
  },
  {
    provider: "mistral",
    model: MISTRAL_SMALL_4,
    baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
  },
  {
    provider: "groq",
    model: GROQ_20B,
    baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
  },
  {
    provider: "openrouter",
    model: OPENROUTER_AUTO_FREE,
    baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
  },
];

/**
 * Only these models may invoke state-mutating tools (`WRITE_TOOLS`).
 * Small/free OpenRouter and smaller fast models are strictly read-only/chat-only.
 */
export const WRITE_SAFE_MODELS = [
  GEMINI_4_PINNED_MODEL,
  GROQ_120B,
  MISTRAL_SMALL_4,
] as const;

export function isReadOnlyFreeModel(
  candidate: Pick<RoutedCandidateSpec, "provider" | "model">,
): boolean {
  return (
    candidate.provider === "openrouter" ||
    candidate.model === "openrouter/free" ||
    candidate.model.endsWith(":free")
  );
}

export function isWriteSafeModel(
  candidate: Pick<RoutedCandidateSpec, "provider" | "model">,
): boolean {
  if (isReadOnlyFreeModel(candidate)) return false;
  return (WRITE_SAFE_MODELS as readonly string[]).includes(candidate.model);
}

export class NoWriteSafeModelError extends LlmRouterError {
  constructor(
    message = "All write-safe AI models are currently unavailable or cooling down.",
    details?: unknown,
  ) {
    super(message, "NO_WRITE_SAFE_MODEL", details);
    this.name = "NoWriteSafeModelError";
  }
}

export const PROFILE_DEFAULT_MAX_TOKENS: Partial<
  Record<AgentModelProfile, number>
> = {
  voice: 180,
  planner: 260,
  ops: 320,
};

export const PROFILE_DEFAULT_TIMEOUT_MS: Partial<
  Record<AgentModelProfile, number>
> = {
  voice: 3500,
  planner: 3500,
  ops: 12000,
  finance: 15000,
  brain: 15000,
  research: 15000,
  strategy: 18000,
};

export const PROFILE_DEFAULT_TEMPERATURE: Partial<
  Record<AgentModelProfile, number>
> = {
  ops: 0.1,
  finance: 0.1,
  brain: 0.1,
  research: 0.1,
};

export const PROFILE_ROUTES: Record<AgentModelProfile, RoutedCandidateSpec[]> =
  {
    voice: [
      {
        provider: "groq",
        model: GROQ_QWEN_3_8_27B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
        modelKwargs: { reasoning_effort: "none" },
      },
      {
        provider: "groq",
        model: GROQ_LLAMA_3_1_8B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      },
      {
        provider: "gemini",
        model: GEMINI_4_PINNED_MODEL,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
        thinkingLevel: "low",
      },
      {
        provider: "mistral",
        model: MISTRAL_SMALL_4,
        baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_GEMMA4_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_AUTO_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
    ],
    ops: [
      {
        provider: "gemini",
        model: GEMINI_4_PINNED_MODEL,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
        thinkingLevel: "low",
      },
      {
        provider: "groq",
        model: GROQ_120B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      },
      {
        provider: "mistral",
        model: MISTRAL_SMALL_4,
        baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      },
    ],
    finance: [
      {
        provider: "gemini",
        model: GEMINI_4_PINNED_MODEL,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
        thinkingLevel: "high",
      },
      {
        provider: "groq",
        model: GROQ_120B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      },
      {
        provider: "mistral",
        model: MISTRAL_SMALL_4,
        baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      },
    ],
    brain: [
      {
        provider: "gemini",
        model: GEMINI_4_PINNED_MODEL,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
        thinkingLevel: "high",
      },
      {
        provider: "groq",
        model: GROQ_120B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      },
      {
        provider: "mistral",
        model: MISTRAL_SMALL_4,
        baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_GEMMA4_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_AUTO_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
    ],
    research: [
      {
        provider: "gemini",
        model: GEMINI_4_PINNED_MODEL,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
        thinkingLevel: "medium",
      },
      {
        provider: "groq",
        model: GROQ_120B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      },
      {
        provider: "mistral",
        model: MISTRAL_SMALL_4,
        baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_GEMMA4_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_AUTO_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
    ],
    strategy: [
      {
        provider: "gemini",
        model: GEMINI_4_PINNED_MODEL,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
        thinkingLevel: "xhigh",
      },
      {
        provider: "groq",
        model: GROQ_120B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      },
      {
        provider: "mistral",
        model: MISTRAL_SMALL_4,
        baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_NEMOTRON_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_AUTO_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
    ],
    planner: [
      {
        provider: "groq",
        model: GROQ_20B,
        baseURL: PROVIDER_ENDPOINTS.groq.baseURL,
      },
      {
        provider: "gemini",
        model: GEMINI_4_PINNED_MODEL,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
        thinkingLevel: "low",
      },
      {
        provider: "mistral",
        model: MISTRAL_SMALL_4,
        baseURL: PROVIDER_ENDPOINTS.mistral.baseURL,
      },
      {
        provider: "gemini",
        model: GEMINI_2_5_FLASH_LITE,
        baseURL: PROVIDER_ENDPOINTS.gemini.baseURL,
      },
      {
        provider: "openrouter",
        model: OPENROUTER_AUTO_FREE,
        baseURL: PROVIDER_ENDPOINTS.openrouter.baseURL,
      },
    ],
  };

export function getRoutedProfileCandidates(
  profile: AgentModelProfile,
): RoutedCandidateSpec[] {
  return PROFILE_ROUTES[profile].map((c) => ({
    ...c,
    ...(c.modelKwargs ? { modelKwargs: { ...c.modelKwargs } } : {}),
  }));
}

/**
 * Returns every unique `cooldown:<provider>:<model>` Redis key across all routed profiles
 * so a single Redis `MGET` can hydrate candidate cooldown state for the entire turn.
 */
export function getAllRoutedCandidateCooldownKeys(): string[] {
  const keys = new Set<string>();
  for (const specs of Object.values(PROFILE_ROUTES)) {
    for (const spec of specs) {
      keys.add(getCooldownKey(spec.provider, spec.model));
    }
  }
  return Array.from(keys);
}

export function extractHttpStatusCode(err: unknown): number {
  if (!err || typeof err !== "object") return 500;
  const obj = err as {
    name?: unknown;
    status?: unknown;
    statusCode?: unknown;
    code?: unknown;
    response?: { status?: unknown };
    cause?: unknown;
    message?: unknown;
  };
  const direct =
    typeof obj.status === "number"
      ? obj.status
      : typeof obj.statusCode === "number"
        ? obj.statusCode
        : typeof obj.response?.status === "number"
          ? obj.response.status
          : null;
  if (direct && direct >= 100 && direct <= 599) return direct;

  if (obj.cause && obj.cause !== err) {
    const nested = extractHttpStatusCode(obj.cause);
    if (nested !== 500) return nested;
  }

  const msg = typeof obj.message === "string" ? obj.message : "";
  if (
    /\b429\b|rate.?limit|quota|resource_exhausted|too many requests/i.test(msg)
  ) {
    return 429;
  }
  if (/\b503\b|service unavailable|overloaded/i.test(msg)) {
    return 503;
  }
  if (/\b401\b|unauthorized/i.test(msg)) return 401;
  if (/\b402\b|payment.?required|need a subscription|subscription/i.test(msg)) {
    return 402;
  }
  if (/\b403\b|forbidden/i.test(msg)) return 403;
  if (
    /\b400\b|bad request|invalid_argument|tool_use_failed|proto\s*field|cannot\s+start\s+list|tool\s+call\s+validation/i.test(
      msg,
    )
  ) {
    return 400;
  }
  if (
    obj.name === "TimeoutError" ||
    obj.name === "AbortError" ||
    /\btimed? ?out\b|\babort(ed)?\b|\btimeout\b/i.test(msg)
  ) {
    return 504;
  }
  return 500;
}

function getSafeErrorSummary(statusCode: number, err: unknown): string {
  const msg = redactSecrets(
    err instanceof Error ? err.message : String(err ?? ""),
  );
  if (statusCode === 429) return "HTTP 429: RATE_LIMIT_EXCEEDED";
  if (statusCode === 503) return "HTTP 503: SERVICE_UNAVAILABLE";
  if (statusCode === 401) return "HTTP 401: UNAUTHORIZED";
  if (statusCode === 402) return "HTTP 402: SUBSCRIPTION_REQUIRED";
  if (statusCode === 403) return "HTTP 403: FORBIDDEN";
  if (statusCode === 400) return `HTTP 400: ${msg.slice(0, 80)}`;
  return `HTTP ${statusCode}: ${msg.slice(0, 64)}`;
}

function redactMessageContent(msg: BaseMessage): BaseMessage {
  if (typeof msg.content !== "string") {
    return msg;
  }
  const clean = redactSecrets(msg.content);
  if (clean === msg.content) return msg;

  const type = msg._getType();
  if (type === "system") return new SystemMessage(clean);
  if (type === "human") return new HumanMessage(clean);
  if (type === "ai") {
    const ai = msg as AIMessage;
    return new AIMessage({
      content: clean,
      tool_calls: ai.tool_calls,
      additional_kwargs: ai.additional_kwargs,
      response_metadata: ai.response_metadata,
    });
  }
  if (type === "tool") {
    const tm = msg as ToolMessage;
    return new ToolMessage({
      content: clean,
      tool_call_id: tm.tool_call_id,
      name: tm.name,
    });
  }
  return new ChatMessage({ content: clean, role: type });
}

function redactRunnableInput(
  input: BaseLanguageModelInput,
): BaseLanguageModelInput {
  if (typeof input === "string") {
    return redactSecrets(input);
  }
  if (Array.isArray(input)) {
    return input.map((item) =>
      item instanceof BaseMessage ? redactMessageContent(item) : item,
    ) as BaseLanguageModelInput;
  }
  return input;
}

interface ProviderTokenUsageLike {
  input_tokens?: number;
  output_tokens?: number;
  total_tokens?: number;
  prompt_tokens?: number;
  completion_tokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
}

function readTokenTuple(meta: ProviderTokenUsageLike | undefined): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
} | null {
  if (!meta || typeof meta !== "object") return null;
  const inputTokens =
    meta.input_tokens ?? meta.prompt_tokens ?? meta.promptTokens ?? 0;
  const outputTokens =
    meta.output_tokens ?? meta.completion_tokens ?? meta.completionTokens ?? 0;
  const totalTokens =
    meta.total_tokens ?? meta.totalTokens ?? inputTokens + outputTokens;
  if (inputTokens > 0 || outputTokens > 0 || totalTokens > 0) {
    return {
      inputTokens,
      outputTokens,
      totalTokens: totalTokens || inputTokens + outputTokens,
    };
  }
  return null;
}

function extractUsageTokens(output: unknown): {
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
} {
  if (!output || typeof output !== "object") {
    return { inputTokens: 0, outputTokens: 0, totalTokens: 0 };
  }

  const record = output as {
    usage_metadata?: ProviderTokenUsageLike;
    response_metadata?: {
      usage?: ProviderTokenUsageLike;
      tokenUsage?: ProviderTokenUsageLike;
      usage_metadata?: ProviderTokenUsageLike;
      x_groq?: { usage?: ProviderTokenUsageLike };
    };
    raw?: {
      usage_metadata?: ProviderTokenUsageLike;
      response_metadata?: {
        usage?: ProviderTokenUsageLike;
        tokenUsage?: ProviderTokenUsageLike;
        x_groq?: { usage?: ProviderTokenUsageLike };
      };
    };
  };

  return (
    readTokenTuple(record.usage_metadata) ??
    readTokenTuple(record.raw?.usage_metadata) ??
    readTokenTuple(record.response_metadata?.usage_metadata) ??
    readTokenTuple(record.response_metadata?.usage) ??
    readTokenTuple(record.response_metadata?.tokenUsage) ??
    readTokenTuple(record.response_metadata?.x_groq?.usage) ??
    readTokenTuple(record.raw?.response_metadata?.usage) ??
    readTokenTuple(record.raw?.response_metadata?.tokenUsage) ??
    readTokenTuple(record.raw?.response_metadata?.x_groq?.usage) ?? {
      inputTokens: 0,
      outputTokens: 0,
      totalTokens: 0,
    }
  );
}

function stripNullKeysRecursively(value: unknown): unknown {
  if (Array.isArray(value)) {
    return value.map(stripNullKeysRecursively);
  }
  if (!value || typeof value !== "object") {
    return value;
  }
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
    if (v !== null && v !== undefined) {
      out[k] = stripNullKeysRecursively(v);
    }
  }
  return out;
}

function appendJsonSchemaReminder(
  input: BaseLanguageModelInput,
  hint: string,
): BaseLanguageModelInput {
  if (typeof input === "string") {
    return `${input}\n\n${hint}`;
  }
  if (Array.isArray(input)) {
    const msgs = [...input];
    const sysIdx = msgs.findIndex(
      (m) => m instanceof BaseMessage && m._getType() === "system",
    );
    if (sysIdx >= 0) {
      const existing = msgs[sysIdx] as SystemMessage;
      const text = typeof existing.content === "string" ? existing.content : "";
      msgs[sysIdx] = new SystemMessage(text ? `${text}\n\n${hint}` : hint);
      return msgs as BaseLanguageModelInput;
    }
    return [new SystemMessage(hint), ...msgs] as BaseLanguageModelInput;
  }
  return input;
}

function unwrapStructuredOutput<TOutput>(
  output: unknown,
  schema?: z.ZodType<TOutput>,
): TOutput {
  const parsed =
    output &&
    typeof output === "object" &&
    "parsed" in output &&
    "raw" in output
      ? (output as { parsed: TOutput }).parsed
      : (output as TOutput);
  if (schema && parsed && typeof parsed === "object") {
    const firstPass = schema.safeParse(parsed);
    if (firstPass.success) return firstPass.data;
    return schema.parse(stripNullKeysRecursively(parsed));
  }
  return parsed;
}

export interface RoutedChatModelOptions<TStructured = unknown> {
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>;
  /**
   * Pre-fetched Redis cooldown lookup map keyed by `cooldown:<provider>:<model>`.
   * When supplied (and no `isCoolingDownFn` override is set), skips per-candidate Redis GETs.
   */
  cooldownMap?: Record<string, boolean> | null;
  /**
   * Pre-fetched Redis TPM/RPM/RPD/TPD counter map from single startup MGET.
   */
  quotaMap?: Record<string, number> | null;
  /** Estimated upcoming request token count for proactive TPM/TPD rotation. */
  estimatedInputTokens?: number;
  /** Disables proactive 85% quota rotation (for diagnostics/overrides). */
  skipQuotaRotation?: boolean;
  /** Optional `"<provider>:<model>"` keys to exclude (e.g. after returning empty output). */
  excludeCandidates?: ReadonlySet<string>;
  tools?: BindToolsInput[];
  structuredSchema?: z.ZodType<TStructured>;
  thinkingLevelOverride?: ThinkingLevel;
  temperature?: number;
  maxTokens?: number;
  /** Hard failover timeout in ms (overrides profile default). */
  timeoutMs?: number;
  agentName?: string;
  streaming?: boolean;
  /** Restricts candidates strictly to `WRITE_SAFE_MODELS` (never free/unreliable tool callers). */
  requireWriteSafe?: boolean;
  onMeta?: (meta: RoutedInvocationMeta) => void;
  // Unit-test dependency overrides:
  isCoolingDownFn?: typeof isCoolingDown;
  setCooldownFn?: typeof setCooldown;
  isSchemaBreakerActiveFn?: typeof isSchemaBreakerActive;
  setSchemaBreakerFn?: typeof setSchemaBreaker;
  buildCandidateModelFn?: (
    candidate: RoutedCandidateSpec,
    apiKey: string,
    opts: {
      temperature?: number;
      maxTokens?: number;
      streaming?: boolean;
      timeoutMs?: number;
    },
  ) => BaseChatModel;
}

export type RoutedChatRunnable<TOutput = unknown> = Runnable<
  BaseLanguageModelInput,
  TOutput
>;

export interface RoutedChatModelResult<TOutput = unknown> {
  model:
    | RunnableWithFallbacks<BaseLanguageModelInput, TOutput>
    | RoutedChatRunnable<TOutput>;
  candidates: RoutedCandidateSpec[];
  primaryCandidate: RoutedCandidateSpec;
}

function createTimeoutScope(
  timeoutMs: number | undefined,
  parentSignal?: AbortSignal,
): {
  signal: AbortSignal | undefined;
  timeoutPromise: Promise<never> | null;
  cleanup: () => void;
} {
  if (!timeoutMs || timeoutMs <= 0) {
    return {
      signal: parentSignal,
      timeoutPromise: null,
      cleanup: () => {},
    };
  }

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | null = null;

  const onParentAbort = () => {
    controller.abort(parentSignal?.reason);
  };

  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }

  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      const timeoutError = Object.assign(
        new Error(`Candidate timed out after ${timeoutMs}ms`),
        { statusCode: 504, name: "TimeoutError" },
      );
      controller.abort(timeoutError);
      reject(timeoutError);
    }, timeoutMs);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref?: () => void }).unref!();
    }
  });
  timeoutPromise.catch(() => {});

  return {
    signal: controller.signal,
    timeoutPromise,
    cleanup: () => {
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (parentSignal) {
        parentSignal.removeEventListener("abort", onParentAbort);
      }
    },
  };
}

export class EmptyCandidateOutputError extends Error {
  readonly statusCode = 502;

  constructor(provider: string, model: string) {
    super(`Candidate ${provider}/${model} returned empty output.`);
    this.name = "EmptyCandidateOutputError";
  }
}

function extractChunkVisibleText(chunk: unknown): string {
  if (!chunk || typeof chunk !== "object") {
    return typeof chunk === "string" ? chunk : "";
  }
  const c = chunk as { content?: unknown; raw?: { content?: unknown } };
  const content = c.content ?? c.raw?.content;
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  let text = "";
  for (const part of content) {
    if (typeof part === "string") {
      text += part;
    } else if (
      part &&
      typeof part === "object" &&
      (part as { type?: unknown }).type === "text" &&
      typeof (part as { text?: unknown }).text === "string"
    ) {
      text += (part as { text: string }).text;
    }
  }
  return text;
}

function chunkHasToolCalls(chunk: unknown): boolean {
  if (!chunk || typeof chunk !== "object") return false;
  const c = chunk as {
    tool_calls?: unknown[];
    tool_call_chunks?: unknown[];
    additional_kwargs?: { tool_calls?: unknown[] };
    raw?: {
      tool_calls?: unknown[];
      tool_call_chunks?: unknown[];
      additional_kwargs?: { tool_calls?: unknown[] };
    };
  };
  return Boolean(
    (Array.isArray(c.tool_call_chunks) && c.tool_call_chunks.length > 0) ||
    (Array.isArray(c.tool_calls) && c.tool_calls.length > 0) ||
    (Array.isArray(c.additional_kwargs?.tool_calls) &&
      c.additional_kwargs.tool_calls.length > 0) ||
    (Array.isArray(c.raw?.tool_call_chunks) &&
      c.raw.tool_call_chunks.length > 0) ||
    (Array.isArray(c.raw?.tool_calls) && c.raw.tool_calls.length > 0) ||
    (Array.isArray(c.raw?.additional_kwargs?.tool_calls) &&
      c.raw.additional_kwargs.tool_calls.length > 0),
  );
}

function isMeaningfulOutput(
  output: unknown,
  hasStructuredSchema: boolean,
): boolean {
  if (hasStructuredSchema) {
    const parsed =
      output &&
      typeof output === "object" &&
      "parsed" in output &&
      "raw" in output
        ? (output as { parsed: unknown }).parsed
        : output;
    return parsed !== null && parsed !== undefined;
  }
  if (typeof output === "string") return output.trim().length > 0;
  return (
    extractChunkVisibleText(output).trim().length > 0 ||
    chunkHasToolCalls(output)
  );
}

async function nextChunkWithIdleTimeout<T>(
  iterator: AsyncIterator<T>,
  idleTimeoutMs: number | undefined,
  signal?: AbortSignal,
): Promise<IteratorResult<T>> {
  const scope = createTimeoutScope(idleTimeoutMs, signal);
  try {
    const nextPromise = iterator.next();
    nextPromise.catch(() => {});
    return scope.timeoutPromise
      ? await Promise.race([nextPromise, scope.timeoutPromise])
      : await nextPromise;
  } finally {
    scope.cleanup();
  }
}

class CandidateTelemetryRunnable<TOutput> extends Runnable<
  BaseLanguageModelInput,
  TOutput
> {
  lc_namespace = ["jarvis", "router", "candidate"];

  constructor(
    private readonly inner: Runnable<BaseLanguageModelInput, TOutput>,
    private readonly candidate: RoutedCandidateSpec,
    private readonly profile: AgentModelProfile,
    private readonly agentName: string,
    private readonly setCooldownFn: typeof setCooldown,
    private readonly setSchemaBreakerFn: typeof setSchemaBreaker,
    private readonly trippedCandidates: Set<string>,
    private readonly boundToolNames: readonly string[],
    private readonly toolSetHash: string,
    private readonly rotationReason: RotationReason,
    private readonly structuredSchema?: z.ZodType<TOutput>,
    private readonly timeoutMs?: number,
    private readonly onMeta?: (meta: RoutedInvocationMeta) => void,
    private readonly estimateMissingUsage: boolean = false,
    private readonly jsonFallbackRunnable?: Runnable<
      BaseLanguageModelInput,
      TOutput
    >,
    private readonly schemaInstructionHint?: string,
  ) {
    super();
    this.name = `${candidate.provider}:${candidate.model}`;
  }

  private async handleFailure(err: unknown, startTime: number): Promise<never> {
    const latencyMs = Math.round(performance.now() - startTime);
    const isEmptyOutput = err instanceof EmptyCandidateOutputError;
    const statusCode = isEmptyOutput ? 502 : extractHttpStatusCode(err);
    const schemaAttr = isEmptyOutput
      ? { isSchemaError: false, toolName: null }
      : parseSchemaErrorAttribution(err, this.boundToolNames);
    const errorKind = schemaAttr.isSchemaError
      ? "schema_invalid"
      : classifyErrorKind(err, statusCode);

    if (errorKind === "schema_invalid") {
      this.trippedCandidates.add(
        getCooldownKey(this.candidate.provider, this.candidate.model),
      );
      if (isRuntimeToolCallMismatch(err)) {
        await this.setCooldownFn(
          this.candidate.provider,
          this.candidate.model,
          30,
        );
      } else {
        await this.setSchemaBreakerFn(
          this.candidate.provider,
          this.candidate.model,
          this.toolSetHash,
        );
      }
    } else {
      const computedCooldown = calculateCooldownSeconds(
        this.candidate.provider,
        statusCode,
        err,
      );
      const cooldownSecs = isEmptyOutput
        ? Math.max(computedCooldown, 30)
        : computedCooldown;
      if (cooldownSecs > 0) {
        this.trippedCandidates.add(
          getCooldownKey(this.candidate.provider, this.candidate.model),
        );
        await this.setCooldownFn(
          this.candidate.provider,
          this.candidate.model,
          cooldownSecs,
        );
      }
    }

    const safeErrorMessage = isEmptyOutput
      ? "EMPTY_MODEL_OUTPUT"
      : errorKind === "schema_invalid"
        ? `SCHEMA_INVALID:${schemaAttr.toolName ?? "unknown"}`
        : getSafeErrorSummary(statusCode, err);

    recordApiUsage({
      surface: "chat",
      operation: "completion",
      provider: this.candidate.provider,
      model: this.candidate.model,
      tier: this.profile,
      agentName: this.agentName,
      thinkingLevel: this.candidate.thinkingLevel,
      inputTokens: 0,
      outputTokens: 0,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      latencyMs,
      statusCode,
      errorKind,
      errorMessage: safeErrorMessage,
    });

    throw err;
  }

  private recordSuccess(
    output: unknown,
    startTime: number,
    fallbackContext?: {
      sanitizedInput?: BaseLanguageModelInput;
      outputText?: string;
    },
  ): void {
    const latencyMs = Math.round(performance.now() - startTime);
    let usage = extractUsageTokens(output);

    if (
      usage.totalTokens === 0 &&
      this.estimateMissingUsage &&
      fallbackContext?.sanitizedInput
    ) {
      const estInput = estimateRequestTokens(fallbackContext.sanitizedInput);
      const outputChars =
        fallbackContext.outputText?.length ??
        (output ? JSON.stringify(output).length : 0);
      const estOutput = Math.max(1, Math.ceil(outputChars / 4));
      usage = {
        inputTokens: estInput,
        outputTokens: estOutput,
        totalTokens: estInput + estOutput,
      };
    }

    recordModelQuotaUsage(
      this.candidate.provider,
      this.candidate.model,
      usage.totalTokens,
    );

    recordApiUsage({
      surface: "chat",
      operation: "completion",
      provider: this.candidate.provider,
      model: this.candidate.model,
      tier: this.profile,
      agentName: this.agentName,
      thinkingLevel: this.candidate.thinkingLevel,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      promptTokens: usage.inputTokens,
      completionTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      latencyMs,
      statusCode: 200,
    });

    this.onMeta?.({
      profile: this.profile,
      agentName: this.agentName,
      provider: this.candidate.provider,
      model: this.candidate.model,
      thinkingLevel: this.candidate.thinkingLevel,
      rotationReason: this.rotationReason,
      inputTokens: usage.inputTokens,
      outputTokens: usage.outputTokens,
      totalTokens: usage.totalTokens,
      latencyMs,
    });
  }

  async invoke(
    input: BaseLanguageModelInput,
    options?: Partial<RunnableConfig>,
  ): Promise<TOutput> {
    const candidateKey = getCooldownKey(
      this.candidate.provider,
      this.candidate.model,
    );
    if (this.trippedCandidates.has(candidateKey)) {
      throw new Error(
        `Candidate ${this.candidate.provider}/${this.candidate.model} is cooling down.`,
      );
    }

    const sanitized = redactRunnableInput(input);
    const startTime = performance.now();
    const timeoutScope = createTimeoutScope(this.timeoutMs, options?.signal);
    const callOptions = timeoutScope.signal
      ? { ...options, signal: timeoutScope.signal }
      : options;

    try {
      let output: unknown;
      let effectiveInput = sanitized;
      try {
        const invokePromise = this.inner.invoke(sanitized, callOptions);
        invokePromise.catch(() => {});
        output = timeoutScope.timeoutPromise
          ? await Promise.race([invokePromise, timeoutScope.timeoutPromise])
          : await invokePromise;
      } catch (primaryErr) {
        if (
          this.jsonFallbackRunnable &&
          this.schemaInstructionHint &&
          isResponseFormatSchemaError(primaryErr)
        ) {
          effectiveInput = appendJsonSchemaReminder(
            sanitized,
            this.schemaInstructionHint,
          );
          const fallbackPromise = this.jsonFallbackRunnable.invoke(
            effectiveInput,
            callOptions,
          );
          fallbackPromise.catch(() => {});
          output = timeoutScope.timeoutPromise
            ? await Promise.race([fallbackPromise, timeoutScope.timeoutPromise])
            : await fallbackPromise;
        } else {
          throw primaryErr;
        }
      }

      const unwrapped = unwrapStructuredOutput<TOutput>(
        output,
        this.structuredSchema,
      );
      if (!isMeaningfulOutput(unwrapped, Boolean(this.structuredSchema))) {
        throw new EmptyCandidateOutputError(
          this.candidate.provider,
          this.candidate.model,
        );
      }
      this.recordSuccess(output, startTime, {
        sanitizedInput: effectiveInput,
        outputText: extractChunkVisibleText(unwrapped),
      });
      return unwrapped;
    } catch (err) {
      return this.handleFailure(err, startTime);
    } finally {
      timeoutScope.cleanup();
    }
  }

  override async *_streamIterator(
    input: BaseLanguageModelInput,
    options?: Partial<RunnableConfig>,
  ): AsyncGenerator<TOutput> {
    const candidateKey = getCooldownKey(
      this.candidate.provider,
      this.candidate.model,
    );
    if (this.trippedCandidates.has(candidateKey)) {
      throw new Error(
        `Candidate ${this.candidate.provider}/${this.candidate.model} is cooling down.`,
      );
    }

    const sanitized = redactRunnableInput(input);
    const startTime = performance.now();
    const firstPayloadScope = createTimeoutScope(
      this.timeoutMs,
      options?.signal,
    );
    const callOptions = firstPayloadScope.signal
      ? { ...options, signal: firstPayloadScope.signal }
      : options;

    let iterator: AsyncIterator<TOutput> | null = null;
    let streamDone = false;
    let flushedMeaningful = false;
    let accumulatedVisibleText = "";
    const bufferedEmptyChunks: TOutput[] = [];
    let lastChunk: unknown = null;
    let totalInput = 0;
    let totalOutput = 0;
    let totalAll = 0;
    let toolCallChunksCount = 0;

    const idleChunkMs = this.timeoutMs
      ? Math.max(this.timeoutMs, 10000)
      : 20000;

    const accumulateUsage = (chunk: TOutput) => {
      lastChunk = chunk;
      const u = extractUsageTokens(chunk);
      if (u.inputTokens > 0) totalInput = u.inputTokens;
      if (u.outputTokens > 0) totalOutput = u.outputTokens;
      if (u.totalTokens > 0) totalAll = u.totalTokens;
      if (chunkHasToolCalls(chunk)) toolCallChunksCount++;
    };

    try {
      const openStreamPromise = (async () => {
        const stream = await this.inner.stream(sanitized, callOptions);
        return stream[Symbol.asyncIterator]();
      })();
      openStreamPromise.catch(() => {});
      iterator = firstPayloadScope.timeoutPromise
        ? await Promise.race([
            openStreamPromise,
            firstPayloadScope.timeoutPromise,
          ])
        : await openStreamPromise;

      while (true) {
        let next: IteratorResult<TOutput>;
        if (!flushedMeaningful) {
          const nextPromise = iterator.next();
          nextPromise.catch(() => {});
          next = firstPayloadScope.timeoutPromise
            ? await Promise.race([
                nextPromise,
                firstPayloadScope.timeoutPromise,
              ])
            : await nextPromise;
        } else {
          next = await nextChunkWithIdleTimeout(
            iterator,
            idleChunkMs,
            options?.signal,
          );
        }

        if (next.done) {
          streamDone = true;
          break;
        }

        const chunk = next.value;
        accumulateUsage(chunk);

        if (flushedMeaningful) {
          yield chunk;
          continue;
        }

        accumulatedVisibleText += extractChunkVisibleText(chunk);
        const hasTools = chunkHasToolCalls(chunk);
        if (accumulatedVisibleText.trim().length === 0 && !hasTools) {
          // Buffer empty role/thinking keepalive chunks so fallback still recovers if stream dies empty.
          bufferedEmptyChunks.push(chunk);
          continue;
        }

        flushedMeaningful = true;
        firstPayloadScope.cleanup();
        for (const buffered of bufferedEmptyChunks) {
          yield buffered;
        }
        bufferedEmptyChunks.length = 0;
        yield chunk;
      }

      if (!flushedMeaningful) {
        throw new EmptyCandidateOutputError(
          this.candidate.provider,
          this.candidate.model,
        );
      }

      this.recordSuccess(
        totalInput > 0 || totalOutput > 0
          ? {
              usage_metadata: {
                input_tokens: totalInput,
                output_tokens: totalOutput,
                total_tokens: totalAll || totalInput + totalOutput,
              },
            }
          : lastChunk,
        startTime,
        {
          sanitizedInput: sanitized,
          outputText:
            accumulatedVisibleText ||
            (toolCallChunksCount > 0
              ? "tool_call".repeat(toolCallChunksCount)
              : ""),
        },
      );
    } catch (err) {
      await this.handleFailure(err, startTime);
    } finally {
      firstPayloadScope.cleanup();
      if (iterator && !streamDone && typeof iterator.return === "function") {
        await iterator.return().catch(() => {});
      }
    }
  }
}

/**
 * Fallback runnable that preserves `.stream()` recovery even if an upstream
 * emitted empty keepalive/thinking chunks or completed empty before failing.
 */
class RoutedFallbackRunnable<TOutput> extends Runnable<
  BaseLanguageModelInput,
  TOutput
> {
  lc_namespace = ["jarvis", "router", "fallbacks"];
  readonly runnable: RoutedChatRunnable<TOutput>;
  readonly fallbacks: RoutedChatRunnable<TOutput>[];
  private readonly allCandidates: RoutedChatRunnable<TOutput>[];

  constructor(candidates: RoutedChatRunnable<TOutput>[]) {
    super();
    if (candidates.length === 0) {
      throw new Error(
        "RoutedFallbackRunnable requires at least one candidate.",
      );
    }
    this.runnable = candidates[0]!;
    this.fallbacks = candidates.slice(1);
    this.allCandidates = candidates;
    this.name = candidates.map((c) => c.name ?? "candidate").join("|");
  }

  async invoke(
    input: BaseLanguageModelInput,
    options?: Partial<RunnableConfig>,
  ): Promise<TOutput> {
    let lastErr: unknown;
    for (const candidate of this.allCandidates) {
      if (options?.signal?.aborted) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error("Invocation aborted.");
      }
      try {
        return await candidate.invoke(input, options);
      } catch (err) {
        lastErr = err;
      }
    }
    throw lastErr;
  }

  override async *_streamIterator(
    input: BaseLanguageModelInput,
    options?: Partial<RunnableConfig>,
  ): AsyncGenerator<TOutput> {
    let lastErr: unknown;
    for (const candidate of this.allCandidates) {
      if (options?.signal?.aborted) {
        throw options.signal.reason instanceof Error
          ? options.signal.reason
          : new Error("Stream invocation aborted.");
      }
      let yieldedToCaller = false;
      try {
        const stream = await candidate.stream(input, options);
        for await (const chunk of stream) {
          yieldedToCaller = true;
          yield chunk;
        }
        return;
      } catch (err) {
        lastErr = err;
        if (yieldedToCaller) {
          throw err;
        }
      }
    }
    throw lastErr;
  }
}

export function resolveCandidateModelKwargs(
  candidate: Pick<RoutedCandidateSpec, "provider" | "model" | "modelKwargs">,
): Record<string, unknown> | undefined {
  if (candidate.provider === "gemini") return undefined;
  const merged: Record<string, unknown> = {
    ...(candidate.model.startsWith("openai/gpt-oss-")
      ? { reasoning_effort: "low", reasoning_format: "hidden" }
      : {}),
    ...(candidate.model === GROQ_QWEN_3_8_27B
      ? { reasoning_effort: "none" }
      : {}),
    ...(candidate.modelKwargs ?? {}),
  };
  return Object.keys(merged).length > 0 ? merged : undefined;
}

export function buildDefaultLangChainModel(
  candidate: RoutedCandidateSpec,
  apiKey: string,
  opts: {
    temperature?: number;
    maxTokens?: number;
    streaming?: boolean;
    timeoutMs?: number;
  },
): BaseChatModel {
  if (candidate.provider === "gemini") {
    const level = candidate.thinkingLevel
      ? resolveGeminiThinkingLevel(candidate.model, candidate.thinkingLevel)
      : undefined;
    // Gemini thinking tokens count against maxOutputTokens; ensure visible reply + tool calls have headroom.
    const effectiveMaxOutputTokens =
      opts.maxTokens !== undefined
        ? level
          ? Math.max(
              opts.maxTokens,
              candidate.thinkingLevel === "low" ? 1024 : 2048,
            )
          : candidate.model.startsWith("gemini-2.5-flash")
            ? Math.max(opts.maxTokens, 1024)
            : opts.maxTokens
        : undefined;

    return new ChatGoogleGenerativeAI({
      model: candidate.model,
      apiKey,
      maxRetries: 0,
      streaming: opts.streaming ?? false,
      temperature: opts.temperature ?? 0.3,
      ...(effectiveMaxOutputTokens !== undefined
        ? { maxOutputTokens: effectiveMaxOutputTokens }
        : {}),
      // Never set reasoning_effort on Gemini; forward thinkingConfig.thinkingLevel exclusively.
      ...(level
        ? {
            thinkingConfig: {
              thinkingLevel: level as GoogleGenerativeAIThinkingLevel,
            },
          }
        : {}),
    });
  }

  const modelKwargs = resolveCandidateModelKwargs(candidate);
  const effectiveOpenAiMaxTokens =
    opts.maxTokens !== undefined
      ? candidate.model.startsWith("openai/gpt-oss-") && opts.maxTokens >= 260
        ? Math.max(opts.maxTokens, 1024)
        : candidate.provider === "mistral" && opts.maxTokens >= 260
          ? Math.max(opts.maxTokens, 768)
          : opts.maxTokens
      : undefined;

  return new ChatOpenAI({
    model: candidate.model,
    apiKey,
    maxRetries: 0,
    useResponsesApi: false,
    streaming: opts.streaming ?? false,
    temperature: opts.temperature ?? 0.3,
    ...(effectiveOpenAiMaxTokens !== undefined
      ? { maxTokens: effectiveOpenAiMaxTokens }
      : {}),
    ...(opts.timeoutMs !== undefined ? { timeout: opts.timeoutMs } : {}),
    ...(modelKwargs ? { modelKwargs } : {}),
    // Mistral rejects stream_options.include_usage with HTTP 422.
    streamUsage: candidate.provider !== "mistral",
    configuration: {
      baseURL: candidate.baseURL,
    },
  });
}

async function resolveKey(
  provider: AiProvider,
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>,
): Promise<string | null> {
  if (resolvedKeys && provider in resolvedKeys) {
    return resolvedKeys[provider] ?? null;
  }
  return resolveProviderKey(provider);
}

/**
 * Builds a LangChain routed chat runnable (with `.withFallbacks()`) for the requested
 * specialist profile, filtering out missing-key or cooling-down candidates first.
 */
export async function createRoutedChatModel<TOutput = AIMessage>(
  profile: AgentModelProfile,
  options?: RoutedChatModelOptions<TOutput>,
): Promise<RoutedChatModelResult<TOutput>> {
  const isCoolingDownFn = options?.isCoolingDownFn ?? isCoolingDown;
  const setCooldownFn = options?.setCooldownFn ?? setCooldown;
  const isSchemaBreakerFn =
    options?.isSchemaBreakerActiveFn ?? isSchemaBreakerActive;
  const setSchemaBreakerFn = options?.setSchemaBreakerFn ?? setSchemaBreaker;
  const buildModelFn =
    options?.buildCandidateModelFn ?? buildDefaultLangChainModel;
  const agentName = options?.agentName ?? profile;
  const resolvedMaxTokens =
    options?.maxTokens ?? PROFILE_DEFAULT_MAX_TOKENS[profile];
  const resolvedTimeoutMs =
    options?.timeoutMs ?? PROFILE_DEFAULT_TIMEOUT_MS[profile];
  const resolvedTemperature =
    options?.temperature ?? PROFILE_DEFAULT_TEMPERATURE[profile];

  const unfilteredSpecs = getRoutedProfileCandidates(profile).map((spec) =>
    spec.provider === "gemini" && options?.thinkingLevelOverride
      ? { ...spec, thinkingLevel: options.thinkingLevelOverride }
      : spec,
  );
  let baseSpecs: RoutedCandidateSpec[];
  if (options?.requireWriteSafe) {
    baseSpecs = unfilteredSpecs.filter((spec) => isWriteSafeModel(spec));
  } else {
    const seenKeys = new Set(
      unfilteredSpecs.map((s) => `${s.provider}:${s.model}`),
    );
    const extraReadFallbacks = READ_ONLY_STABLE_FALLBACKS.filter(
      (s) => !seenKeys.has(`${s.provider}:${s.model}`),
    );
    baseSpecs = [...unfilteredSpecs, ...extraReadFallbacks];
  }

  const boundToolNames = extractToolNames(options?.tools);
  const toolSetHash = computeToolSetHash(boundToolNames);
  const estTokens =
    options?.estimatedInputTokens ??
    (options?.tools && options.tools.length > 0
      ? estimateRequestTokens(undefined, options.tools)
      : 500);

  const healthySpecs: Array<{
    spec: RoutedCandidateSpec;
    apiKey: string;
    reason: RotationReason;
  }> = [];
  const quotaDemotedSpecs: Array<{
    spec: RoutedCandidateSpec;
    apiKey: string;
    reason: RotationReason;
  }> = [];

  let configuredCount = 0;
  let coolingCount = 0;
  let firstSkippedReason: RotationReason | null = null;

  for (const spec of baseSpecs) {
    const apiKey = await resolveKey(
      spec.provider as AiProvider,
      options?.resolvedKeys,
    );
    if (!apiKey) continue;
    configuredCount++;

    if (options?.excludeCandidates?.has(`${spec.provider}:${spec.model}`)) {
      coolingCount++;
      firstSkippedReason ??= "empty_output";
      continue;
    }

    const cooldownKey = getCooldownKey(spec.provider, spec.model);
    const cooling =
      options?.cooldownMap && !options?.isCoolingDownFn
        ? Boolean(options.cooldownMap[cooldownKey]) ||
          isLocallyCoolingDown(spec.provider, spec.model)
        : await isCoolingDownFn(spec.provider, spec.model);
    if (cooling) {
      coolingCount++;
      firstSkippedReason ??= "rate_limit_cooldown";
      continue;
    }

    const schemaBroken =
      isLocallySchemaBreakerActive(spec.provider, spec.model, toolSetHash) ||
      (await isSchemaBreakerFn(spec.provider, spec.model, toolSetHash));
    if (schemaBroken) {
      coolingCount++;
      firstSkippedReason ??= "schema_breaker";
      continue;
    }

    if (!options?.skipQuotaRotation) {
      const quotaCheck = evaluateCandidateQuota(
        spec.provider,
        spec.model,
        estTokens,
        options?.quotaMap,
      );
      if (!quotaCheck.allowed && quotaCheck.blockReason) {
        firstSkippedReason ??= quotaCheck.blockReason;
        quotaDemotedSpecs.push({
          spec,
          apiKey,
          reason: quotaCheck.blockReason,
        });
        continue;
      }
    }

    healthySpecs.push({
      spec,
      apiKey,
      reason:
        healthySpecs.length === 0
          ? (firstSkippedReason ?? "primary")
          : "fallback_after_error",
    });
  }

  let orderedHealthySpecs = healthySpecs;
  const shouldRankBalanced =
    !options?.skipQuotaRotation &&
    healthySpecs.length > 1 &&
    (options?.quotaMap !== undefined || !options?.buildCandidateModelFn);
  if (shouldRankBalanced) {
    const ranked = rankBalancedCandidates(
      healthySpecs.map((entry) => ({
        provider: entry.spec.provider,
        model: entry.spec.model,
        entry,
      })),
      {
        quotaMap: options?.quotaMap,
        preferLightweight:
          Boolean(options?.quotaMap) && options?.requireWriteSafe === false,
        hasTools: Boolean(options?.tools && options.tools.length > 0),
      },
    );
    const topOriginalKey = `${healthySpecs[0]!.spec.provider}:${healthySpecs[0]!.spec.model}`;
    const topRankedKey = `${ranked[0]!.item.provider}:${ranked[0]!.item.model}`;
    orderedHealthySpecs = ranked.map((r, idx) => {
      if (idx === 0 && topRankedKey !== topOriginalKey) {
        const promotedReason: RotationReason =
          firstSkippedReason ??
          (r.tokenSaved
            ? "token_save"
            : r.balanced
              ? "load_balance"
              : "primary");
        return { ...r.item.entry, reason: promotedReason };
      }
      if (idx > 0 && r.item.entry.reason === "primary") {
        return { ...r.item.entry, reason: "fallback_after_error" };
      }
      return r.item.entry;
    });
  }

  // If every non-cooling candidate is past 85% soft quota headroom, allow demoted specs
  // in original order as last resort (still respecting WRITE_SAFE + active 429 cooldowns).
  const activeSpecs =
    orderedHealthySpecs.length > 0 ? orderedHealthySpecs : quotaDemotedSpecs;

  if (activeSpecs.length === 0) {
    if (options?.requireWriteSafe) {
      throw new NoWriteSafeModelError(
        configuredCount === 0
          ? "No write-safe AI model key is configured. Add Gemini, Groq (120B), or Mistral in Connections."
          : "All write-safe AI models are currently cooling down. Please wait a moment or ask a read-only question.",
        { configuredCount, coolingCount },
      );
    }
    if (configuredCount === 0) {
      throw new LlmRouterError(
        "No AI providers are currently configured. Add keys on /admin/settings.",
        "NO_PROVIDERS_AVAILABLE",
      );
    }
    throw new LlmRouterError(
      "All configured AI models are currently cooling down due to rate limits. Please try again shortly.",
      "ALL_CANDIDATES_FAILED",
      { coolingCount },
    );
  }

  const trippedCandidates = new Set<string>();

  const wrappedRunnables: RoutedChatRunnable<TOutput>[] = activeSpecs.map(
    ({ spec, apiKey, reason }, idx) => {
      const baseModel = buildModelFn(spec, apiKey, {
        temperature: resolvedTemperature,
        maxTokens: resolvedMaxTokens,
        streaming: options?.streaming,
        timeoutMs: resolvedTimeoutMs,
      });

      let configured: Runnable<BaseLanguageModelInput, unknown> = baseModel;
      let zodValidator: z.ZodType<TOutput> | undefined;
      let jsonFallbackRunnable:
        Runnable<BaseLanguageModelInput, TOutput> | undefined;
      let schemaInstructionHint: string | undefined;

      if (options?.structuredSchema) {
        if (typeof baseModel.withStructuredOutput === "function") {
          const normalizedSchema = normalizeStructuredSchemaForProvider(
            options.structuredSchema,
            spec.provider,
          );
          const safeSchemaName =
            (agentName || "jarvis_output")
              .replace(/[^a-zA-Z0-9_-]/g, "_")
              .slice(0, 48) || "jarvis_output";
          configured = baseModel.withStructuredOutput(
            normalizedSchema as unknown as z.ZodType<TOutput>,
            spec.provider === "gemini"
              ? { includeRaw: true }
              : { includeRaw: true, strict: false, name: safeSchemaName },
          );
          if (spec.provider !== "gemini") {
            jsonFallbackRunnable = baseModel.withStructuredOutput(
              normalizedSchema as unknown as z.ZodType<TOutput>,
              { includeRaw: true, method: "jsonMode" },
            ) as unknown as Runnable<BaseLanguageModelInput, TOutput>;
            schemaInstructionHint =
              buildCompactSchemaInstruction(normalizedSchema);
          }
          zodValidator = options.structuredSchema;
        }
      } else if (options?.tools && options.tools.length > 0) {
        if (typeof baseModel.bindTools === "function") {
          const normalizedTools = normalizeToolsForProvider(
            options.tools,
            spec.provider,
          );
          configured = baseModel.bindTools(
            normalizedTools as unknown as BindToolsInput[],
          );
        }
      }

      const effectiveReason: RotationReason =
        idx === 0 ? reason : "fallback_after_error";

      return new CandidateTelemetryRunnable<TOutput>(
        configured as Runnable<BaseLanguageModelInput, TOutput>,
        spec,
        profile,
        agentName,
        setCooldownFn,
        setSchemaBreakerFn,
        trippedCandidates,
        boundToolNames,
        toolSetHash,
        effectiveReason,
        zodValidator,
        resolvedTimeoutMs,
        options?.onMeta,
        !options?.buildCandidateModelFn,
        jsonFallbackRunnable,
        schemaInstructionHint,
      );
    },
  );

  const chained: RoutedChatRunnable<TOutput> =
    wrappedRunnables.length > 1
      ? new RoutedFallbackRunnable<TOutput>(wrappedRunnables)
      : wrappedRunnables[0]!;

  return {
    model: chained,
    candidates: activeSpecs.map((a) => a.spec),
    primaryCandidate: activeSpecs[0]!.spec,
  };
}
