/**
 * @file llm-router.ts
 * @description Multi-provider tiered LLM router with automatic circuit breaking,
 *              cooldown failover, secret redaction, and usage telemetry.
 *
 * @responsibilities
 * - Execute chat completions against OpenAI-compatible endpoints (Groq, Gemini, Mistral, OpenRouter).
 * - Enforce tier failover order (fast: Groq -> Gemini -> Mistral -> OpenRouter; reasoning: Gemini -> Groq -> Mistral -> OpenRouter).
 * - Check Upstash/local cooldowns and skip unavailable providers.
 * - Set cooldowns on HTTP 429 and 503 errors and silently fail over.
 * - Sanitize outbound messages before sending to external APIs.
 * - Record latency and token usage metrics in LlmUsageLog (omitting prompt content).
 *
 * @dependencies
 * - openai: Official OpenAI Node SDK used with provider baseURLs
 * - src/server/db/prisma.ts: Database client for usage logging
 * - src/server/jarvis/circuit-breaker.ts: Cooldown status and setter
 * - src/server/jarvis/redaction.ts: Secret sanitization
 * - src/server/jarvis/router-config.ts: Tier route definitions
 * - src/server/jarvis/types.ts: Type contracts and error definitions
 *
 * @usedBy
 * - src/server/jarvis/fact-extraction.ts
 * - src/server/jarvis/persona-repository.ts
 * - src/server/actions/jarvis.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import OpenAI from "openai";
import type { BindToolsInput } from "@langchain/core/language_models/chat_models";

import {
  estimateRequestTokens,
  evaluateCandidateQuota,
  rankBalancedCandidates,
  recordModelQuotaUsage,
} from "./router/quota-rotator";
import { extractHttpStatusCode } from "./router/model-factory";
import { normalizeOpenAiCompatToolsForProvider } from "./router/tool-schema-normalizer";
import { classifyErrorKind, recordApiUsage } from "./usage-log";
import {
  calculateCooldownSeconds,
  isCoolingDown,
  setCooldown,
} from "./circuit-breaker";
import { redactMessages } from "./redaction";
import { resolveTierCandidates } from "./router-config";
import { type AiProvider, resolveProviderKey } from "./provider-secret-service";
import { getJarvisSettings } from "./voice-settings-repository";
import {
  LlmRouterError,
  type LlmCompletionOptions,
  type LlmCompletionResult,
  type LlmProviderName,
  type LlmToolCall,
} from "./types";

export interface LlmStreamCallbacks {
  onToken?: (delta: string) => void;
  signal?: AbortSignal;
  createStream?: (
    candidate: { provider: LlmProviderName; model: string; baseURL: string },
    params: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming,
    signal?: AbortSignal,
  ) => Promise<AsyncIterable<OpenAI.Chat.Completions.ChatCompletionChunk>>;
}

const STREAM_CANDIDATE_TIMEOUT_MS = 20000;

const clientCache = new Map<string, OpenAI>();

function getOpenAIClient(apiKey: string, baseURL: string): OpenAI {
  const cacheKey = `${baseURL}:${apiKey}`;
  let client = clientCache.get(cacheKey);
  if (!client) {
    client = new OpenAI({
      apiKey,
      baseURL,
      timeout: 30000,
    });
    clientCache.set(cacheKey, client);
  }
  return client;
}

/**
 * Extracts a safe, concise error code without echoing prompt content into database logs.
 */
function getSafeErrorCode(statusCode: number, err: unknown): string {
  const errObj = err as {
    code?: string | number;
    error?: { code?: string; type?: string };
  };
  const customCode = errObj?.code || errObj?.error?.code || errObj?.error?.type;
  if (customCode && typeof customCode === "string" && customCode.length < 50) {
    return `HTTP ${statusCode}: ${customCode.toUpperCase()}`;
  }
  switch (statusCode) {
    case 400:
      return "HTTP 400: BAD_REQUEST";
    case 401:
      return "HTTP 401: UNAUTHORIZED";
    case 403:
      return "HTTP 403: FORBIDDEN";
    case 404:
      return "HTTP 404: NOT_FOUND";
    case 429:
      return "HTTP 429: RATE_LIMIT_EXCEEDED";
    case 500:
      return "HTTP 500: INTERNAL_SERVER_ERROR";
    case 502:
      return "HTTP 502: BAD_GATEWAY";
    case 503:
      return "HTTP 503: SERVICE_UNAVAILABLE";
    case 504:
      return "HTTP 504: GATEWAY_TIMEOUT";
    default:
      return `HTTP ${statusCode}: ERROR`;
  }
}

function buildChatCompletionParams(
  provider: LlmProviderName,
  model: string,
  sanitizedMessages: LlmCompletionOptions["messages"],
  options: LlmCompletionOptions,
): OpenAI.Chat.Completions.ChatCompletionCreateParamsNonStreaming {
  const normalizedTools =
    options.tools && options.tools.length > 0
      ? (normalizeOpenAiCompatToolsForProvider(
          options.tools as unknown as BindToolsInput[],
          provider,
        ) as unknown as OpenAI.Chat.Completions.ChatCompletionTool[])
      : undefined;

  return {
    model,
    messages: sanitizedMessages.map((m) => {
      const formatted: {
        role: "system" | "user" | "assistant" | "tool";
        content: string | null;
        tool_call_id?: string;
        tool_calls?: Array<{
          id: string;
          type: "function";
          function: { name: string; arguments: string };
        }>;
      } = {
        role: m.role,
        content: m.content ?? null,
      };
      if (m.tool_call_id) formatted.tool_call_id = m.tool_call_id;
      if (m.tool_calls) formatted.tool_calls = m.tool_calls;
      return formatted as OpenAI.Chat.Completions.ChatCompletionMessageParam;
    }),
    temperature: options.temperature ?? 0.7,
    max_tokens: options.maxTokens,
    ...(options.responseFormat
      ? { response_format: options.responseFormat }
      : {}),
    ...(normalizedTools && normalizedTools.length > 0
      ? {
          tools: normalizedTools,
          ...(options.toolChoice
            ? {
                tool_choice:
                  options.toolChoice as OpenAI.Chat.Completions.ChatCompletionToolChoiceOption,
              }
            : {}),
        }
      : {}),
  };
}

async function resolveCandidateKey(
  provider: AiProvider,
  resolvedKeys?: Partial<Record<LlmProviderName, string | null>>,
): Promise<string | null> {
  if (resolvedKeys && provider in resolvedKeys) {
    return resolvedKeys[provider] ?? null;
  }
  return resolveProviderKey(provider);
}

function throwExhaustedRouterError(
  configuredCount: number,
  attemptedCount: number,
  coolingDownCount: number,
  failureReasons: string[],
): never {
  if (configuredCount === 0) {
    throw new LlmRouterError(
      "No AI providers are currently configured. Please configure GROQ_API_KEY, GEMINI_API_KEY, MISTRAL_API_KEY, or OPENROUTER_API_KEY in /admin/settings or your server environment.",
      "NO_PROVIDERS_AVAILABLE",
      { failureReasons },
    );
  }

  if (attemptedCount === 0 && coolingDownCount === configuredCount) {
    throw new LlmRouterError(
      "All configured AI models are currently cooling down due to rate limits. Please try again shortly.",
      "ALL_CANDIDATES_FAILED",
      { failureReasons, coolingDownCount },
    );
  }

  throw new LlmRouterError(
    "All configured AI models are currently rate-limited or experiencing outages. Please try again in a few moments.",
    "ALL_CANDIDATES_FAILED",
    { failureReasons },
  );
}

interface PreparedCandidate {
  provider: LlmProviderName;
  model: string;
  baseURL: string;
  apiKey: string;
}

/**
 * Resolves configured keys, skips active cooldowns, and load-balances / rotates
 * candidates across providers using minute/day quota counters.
 */
async function prepareRoutedCandidates(
  options: LlmCompletionOptions,
  sanitizedMessages: LlmCompletionOptions["messages"],
): Promise<{
  activeCandidates: PreparedCandidate[];
  configuredCount: number;
  coolingDownCount: number;
}> {
  const jarvisSettings = await getJarvisSettings().catch(() => ({
    modelPreferences: null,
  }));
  const candidates = resolveTierCandidates(
    options.tier,
    jarvisSettings.modelPreferences,
  );
  if (!candidates || candidates.length === 0) {
    throw new LlmRouterError(
      `No route configuration defined for tier "${options.tier}".`,
      "NO_PROVIDERS_AVAILABLE",
    );
  }

  const estimatedTokens = Math.max(
    256,
    Math.ceil(
      sanitizedMessages.reduce((sum, m) => sum + (m.content?.length ?? 0), 0) /
        4,
    ) +
      (options.tools?.length ?? 0) * 140,
  );

  let configuredCount = 0;
  let coolingDownCount = 0;
  const healthy: PreparedCandidate[] = [];
  const quotaDemoted: PreparedCandidate[] = [];

  for (const candidate of candidates) {
    const apiKey = await resolveCandidateKey(
      candidate.provider as AiProvider,
      options.resolvedKeys,
    );
    if (!apiKey) continue;
    configuredCount++;

    const coolingDown = await isCoolingDown(
      candidate.provider,
      candidate.model,
    );
    if (coolingDown) {
      coolingDownCount++;
      continue;
    }

    const prepared: PreparedCandidate = { ...candidate, apiKey };
    const quota = evaluateCandidateQuota(
      candidate.provider,
      candidate.model,
      estimatedTokens,
    );
    if (!quota.allowed) {
      quotaDemoted.push(prepared);
    } else {
      healthy.push(prepared);
    }
  }

  const preferLightweight =
    options.tier === "fast" ||
    (!options.tools?.length && !options.responseFormat);
  const balancedHealthy =
    healthy.length > 1
      ? rankBalancedCandidates(healthy, {
          preferLightweight,
          hasTools: Boolean(options.tools && options.tools.length > 0),
        }).map((r) => r.item)
      : healthy;

  return {
    activeCandidates:
      balancedHealthy.length > 0 ? balancedHealthy : quotaDemoted,
    configuredCount,
    coolingDownCount,
  };
}

async function recordManualCandidateFailure(
  candidate: PreparedCandidate,
  tier: LlmCompletionOptions["tier"],
  err: unknown,
  startTime: number,
  failureReasons: string[],
): Promise<void> {
  const latencyMs = Math.round(performance.now() - startTime);
  const errObj = err as {
    status?: number;
    statusCode?: number;
    message?: string;
  };
  const extractedStatus = extractHttpStatusCode(err);
  const statusCode =
    extractedStatus !== 500
      ? extractedStatus
      : errObj?.statusCode || errObj?.status || 500;
  const rawMessage = err instanceof Error ? err.message : String(err);

  failureReasons.push(
    `${candidate.provider}/${candidate.model} [HTTP ${statusCode}]: ${rawMessage}`,
  );

  const cooldownSecs = calculateCooldownSeconds(
    candidate.provider,
    statusCode,
    err,
  );
  const effectiveCooldown =
    statusCode === 502 && /empty/i.test(rawMessage)
      ? Math.max(cooldownSecs, 30)
      : cooldownSecs;
  if (effectiveCooldown > 0) {
    await setCooldown(candidate.provider, candidate.model, effectiveCooldown);
  }

  recordApiUsage({
    surface: "chat",
    operation: "completion",
    provider: candidate.provider,
    model: candidate.model,
    tier,
    promptTokens: 0,
    completionTokens: 0,
    totalTokens: 0,
    latencyMs,
    statusCode,
    errorKind: classifyErrorKind(err, statusCode),
    errorMessage: getSafeErrorCode(statusCode, err),
  });
}

function createStreamTimeoutScope(
  timeoutMs: number,
  parentSignal?: AbortSignal,
): {
  signal: AbortSignal;
  wasTimedOut: () => boolean;
  resetIdle: () => void;
  cleanup: () => void;
} {
  const controller = new AbortController();
  let timedOut = false;
  let timer: ReturnType<typeof setTimeout> | null = null;

  const arm = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort(
        Object.assign(new Error(`Stream timed out after ${timeoutMs}ms`), {
          statusCode: 504,
          name: "TimeoutError",
        }),
      );
    }, timeoutMs);
    if (typeof (timer as { unref?: () => void }).unref === "function") {
      (timer as { unref?: () => void }).unref!();
    }
  };

  const onParentAbort = () => controller.abort(parentSignal?.reason);
  if (parentSignal) {
    if (parentSignal.aborted) {
      controller.abort(parentSignal.reason);
    } else {
      parentSignal.addEventListener("abort", onParentAbort, { once: true });
    }
  }
  arm();

  return {
    signal: controller.signal,
    wasTimedOut: () => timedOut,
    resetIdle: () => {
      if (!controller.signal.aborted) arm();
    },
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

/**
 * Executes an LLM completion across the prioritized provider cascade for the specified tier.
 * Rotates across healthy providers, skips 85%-exhausted quotas, and fails over on errors or empty outputs.
 */
export async function executeLlmCompletion(
  options: LlmCompletionOptions,
): Promise<LlmCompletionResult> {
  const sanitizedMessages = redactMessages(options.messages);
  const { activeCandidates, configuredCount, coolingDownCount } =
    await prepareRoutedCandidates(options, sanitizedMessages);

  let attemptedCount = 0;
  const failureReasons: string[] = [];

  for (const candidate of activeCandidates) {
    attemptedCount++;
    const startTime = performance.now();

    try {
      const client = getOpenAIClient(candidate.apiKey, candidate.baseURL);

      const completion = await client.chat.completions.create(
        buildChatCompletionParams(
          candidate.provider,
          candidate.model,
          sanitizedMessages,
          options,
        ),
      );

      const latencyMs = Math.round(performance.now() - startTime);
      const choice = completion.choices?.[0];
      const content = choice?.message?.content ?? "";
      const rawToolCalls = choice?.message?.tool_calls;
      const toolCalls = rawToolCalls
        ? rawToolCalls
            .filter(
              (
                tc,
              ): tc is typeof tc & {
                type: "function";
                function: { name: string; arguments: string };
              } => tc.type === "function" && "function" in tc,
            )
            .map((tc) => ({
              id: tc.id,
              type: "function" as const,
              function: {
                name: tc.function.name,
                arguments: tc.function.arguments,
              },
            }))
        : undefined;

      if (
        content.trim().length === 0 &&
        (!toolCalls || toolCalls.length === 0)
      ) {
        throw Object.assign(
          new Error(`Empty model completion output from ${candidate.model}`),
          { statusCode: 502 },
        );
      }

      const promptTokens = completion.usage?.prompt_tokens ?? 0;
      const completionTokens = completion.usage?.completion_tokens ?? 0;
      const totalTokens =
        completion.usage?.total_tokens ?? promptTokens + completionTokens;

      recordModelQuotaUsage(candidate.provider, candidate.model, totalTokens);

      recordApiUsage({
        surface: "chat",
        operation: "completion",
        provider: candidate.provider,
        model: candidate.model,
        tier: options.tier,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs,
        statusCode: 200,
      });

      return {
        content,
        toolCalls,
        provider: candidate.provider,
        model: candidate.model,
        tier: options.tier,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs,
      };
    } catch (err: unknown) {
      await recordManualCandidateFailure(
        candidate,
        options.tier,
        err,
        startTime,
        failureReasons,
      );
    }
  }

  throwExhaustedRouterError(
    configuredCount,
    attemptedCount,
    coolingDownCount,
    failureReasons,
  );
}

/**
 * Streams an LLM completion (`stream: true`), forwarding text deltas as they arrive,
 * rotating across healthy providers, and failing over cleanly on pre-token errors or empty outputs.
 */
export async function executeLlmStream(
  options: LlmCompletionOptions,
  streamCallbacks?: LlmStreamCallbacks,
): Promise<LlmCompletionResult> {
  const sanitizedMessages = redactMessages(options.messages);
  const { activeCandidates, configuredCount, coolingDownCount } =
    await prepareRoutedCandidates(options, sanitizedMessages);

  let attemptedCount = 0;
  const failureReasons: string[] = [];

  for (const candidate of activeCandidates) {
    if (streamCallbacks?.signal?.aborted) {
      throw new LlmRouterError(
        "Streaming completion aborted by client.",
        "ALL_CANDIDATES_FAILED",
      );
    }

    attemptedCount++;
    const startTime = performance.now();
    let emittedAnyToken = false;
    const timeoutScope = createStreamTimeoutScope(
      STREAM_CANDIDATE_TIMEOUT_MS,
      streamCallbacks?.signal,
    );

    try {
      const baseParams = buildChatCompletionParams(
        candidate.provider,
        candidate.model,
        sanitizedMessages,
        options,
      );
      const streamParams: OpenAI.Chat.Completions.ChatCompletionCreateParamsStreaming =
        {
          ...baseParams,
          stream: true,
          // Mistral's OpenAI-compatible API rejects stream_options with HTTP 422.
          ...(candidate.provider !== "mistral"
            ? { stream_options: { include_usage: true } }
            : {}),
        };

      const stream = streamCallbacks?.createStream
        ? await streamCallbacks.createStream(
            candidate,
            streamParams,
            timeoutScope.signal,
          )
        : await getOpenAIClient(
            candidate.apiKey,
            candidate.baseURL,
          ).chat.completions.create(streamParams, {
            signal: timeoutScope.signal,
          });

      let content = "";
      let flushedTokens = false;
      const bufferedWhitespace: string[] = [];
      let promptTokens = 0;
      let completionTokens = 0;
      let totalTokens = 0;
      const toolCallAcc = new Map<
        number,
        { id: string; name: string; arguments: string }
      >();

      for await (const chunk of stream) {
        timeoutScope.resetIdle();
        if (chunk.usage) {
          promptTokens = chunk.usage.prompt_tokens ?? promptTokens;
          completionTokens = chunk.usage.completion_tokens ?? completionTokens;
          totalTokens =
            chunk.usage.total_tokens ?? promptTokens + completionTokens;
        }

        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === "string" && delta.content.length > 0) {
          content += delta.content;
          if (!flushedTokens && content.trim().length === 0) {
            bufferedWhitespace.push(delta.content);
          } else {
            if (!flushedTokens) {
              flushedTokens = true;
              emittedAnyToken = true;
              for (const pending of bufferedWhitespace) {
                streamCallbacks?.onToken?.(pending);
              }
              bufferedWhitespace.length = 0;
            }
            emittedAnyToken = true;
            streamCallbacks?.onToken?.(delta.content);
          }
        }

        if (Array.isArray(delta.tool_calls)) {
          for (const tcDelta of delta.tool_calls) {
            const idx = tcDelta.index ?? 0;
            const current = toolCallAcc.get(idx) ?? {
              id: "",
              name: "",
              arguments: "",
            };
            if (tcDelta.id) current.id = tcDelta.id;
            if (typeof tcDelta.function?.name === "string") {
              current.name += tcDelta.function.name;
            }
            if (typeof tcDelta.function?.arguments === "string") {
              current.arguments += tcDelta.function.arguments;
            }
            toolCallAcc.set(idx, current);
          }
        }
      }

      const latencyMs = Math.round(performance.now() - startTime);
      const assembledToolCalls: LlmToolCall[] | undefined =
        toolCallAcc.size > 0
          ? Array.from(toolCallAcc.entries())
              .sort((a, b) => a[0] - b[0])
              .filter(([, tc]) => tc.name.trim().length > 0)
              .map(([idx, tc]) => ({
                id: tc.id || `call_${idx}`,
                type: "function" as const,
                function: {
                  name: tc.name,
                  arguments: tc.arguments || "{}",
                },
              }))
          : undefined;

      if (
        content.trim().length === 0 &&
        (!assembledToolCalls || assembledToolCalls.length === 0)
      ) {
        throw Object.assign(
          new Error(`Empty model stream output from ${candidate.model}`),
          { statusCode: 502 },
        );
      }

      if (totalTokens === 0 && !streamCallbacks?.createStream) {
        promptTokens = estimateRequestTokens(
          sanitizedMessages.map((m) => m.content ?? "").join("\n"),
          options.tools as unknown as BindToolsInput[] | undefined,
        );
        const toolChars = assembledToolCalls
          ? JSON.stringify(assembledToolCalls).length
          : 0;
        completionTokens = Math.max(
          1,
          Math.ceil((content.length + toolChars) / 4),
        );
        totalTokens = promptTokens + completionTokens;
      }

      recordModelQuotaUsage(candidate.provider, candidate.model, totalTokens);

      recordApiUsage({
        surface: "chat",
        operation: "completion",
        provider: candidate.provider,
        model: candidate.model,
        tier: options.tier,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs,
        statusCode: 200,
      });

      return {
        content,
        toolCalls:
          assembledToolCalls && assembledToolCalls.length > 0
            ? assembledToolCalls
            : undefined,
        provider: candidate.provider,
        model: candidate.model,
        tier: options.tier,
        promptTokens,
        completionTokens,
        totalTokens,
        latencyMs,
      };
    } catch (err: unknown) {
      if (streamCallbacks?.signal?.aborted) {
        throw err;
      }

      const effectiveErr = timeoutScope.wasTimedOut()
        ? Object.assign(
            new Error(
              `Candidate ${candidate.provider}/${candidate.model} timed out after ${STREAM_CANDIDATE_TIMEOUT_MS}ms`,
            ),
            { statusCode: 504 },
          )
        : err;

      await recordManualCandidateFailure(
        candidate,
        options.tier,
        effectiveErr,
        startTime,
        failureReasons,
      );

      // Once visible tokens were streamed to the UI, switching providers would duplicate or splice replies.
      if (emittedAnyToken) {
        const rawMessage =
          effectiveErr instanceof Error
            ? effectiveErr.message
            : String(effectiveErr);
        throw new LlmRouterError(
          `Stream interrupted on ${candidate.provider}/${candidate.model}: ${rawMessage}`,
          "ALL_CANDIDATES_FAILED",
          { failureReasons },
        );
      }
    } finally {
      timeoutScope.cleanup();
    }
  }

  throwExhaustedRouterError(
    configuredCount,
    attemptedCount,
    coolingDownCount,
    failureReasons,
  );
}
