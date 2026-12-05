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

import { normalizeOpenAiCompatToolsForProvider } from "./router/tool-schema-normalizer";
import { recordApiUsage } from "./usage-log";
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

/**
 * Executes an LLM completion across the prioritized provider cascade for the specified tier.
 * Silently fails over to subsequent candidates upon 429/503 rate limits or errors.
 */
export async function executeLlmCompletion(
  options: LlmCompletionOptions,
): Promise<LlmCompletionResult> {
  const jarvisSettings = await getJarvisSettings();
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

  // Redact secrets and keys from all outbound messages
  const sanitizedMessages = redactMessages(options.messages);

  let configuredCount = 0;
  let coolingDownCount = 0;
  let attemptedCount = 0;
  const failureReasons: string[] = [];

  for (const candidate of candidates) {
    const apiKey = await resolveCandidateKey(
      candidate.provider as AiProvider,
      options.resolvedKeys,
    );

    // Skip if API key is not configured in database or environment
    if (!apiKey) {
      continue;
    }
    configuredCount++;

    // Skip if candidate is currently cooling down
    const coolingDown = await isCoolingDown(
      candidate.provider,
      candidate.model,
    );
    if (coolingDown) {
      coolingDownCount++;
      continue;
    }

    attemptedCount++;
    const startTime = performance.now();

    try {
      const client = getOpenAIClient(apiKey, candidate.baseURL);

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

      const promptTokens = completion.usage?.prompt_tokens ?? 0;
      const completionTokens = completion.usage?.completion_tokens ?? 0;
      const totalTokens =
        completion.usage?.total_tokens ?? promptTokens + completionTokens;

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
      const latencyMs = Math.round(performance.now() - startTime);
      const errObj = err as {
        status?: number;
        statusCode?: number;
        message?: string;
      };
      const statusCode = errObj?.status || errObj?.statusCode || 500;
      const rawMessage = err instanceof Error ? err.message : String(err);

      failureReasons.push(
        `${candidate.provider}/${candidate.model} [HTTP ${statusCode}]: ${rawMessage}`,
      );

      // Compute cooldown duration if error indicates rate limit or temporary outage
      const cooldownSecs = calculateCooldownSeconds(
        candidate.provider,
        statusCode,
        err,
      );
      if (cooldownSecs > 0) {
        await setCooldown(candidate.provider, candidate.model, cooldownSecs);
      }

      // Record error telemetry with safe status/code only (never write prompt or provider echo to log)
      recordApiUsage({
        surface: "chat",
        operation: "completion",
        provider: candidate.provider,
        model: candidate.model,
        tier: options.tier,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs,
        statusCode,
        errorMessage: getSafeErrorCode(statusCode, err),
      });

      // Failover stays silent, continue to next candidate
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
 * Streams an LLM completion (`stream: true`), forwarding text deltas as they arrive
 * and assembling streamed tool_calls deltas cleanly before returning the final turn result.
 */
export async function executeLlmStream(
  options: LlmCompletionOptions,
  streamCallbacks?: LlmStreamCallbacks,
): Promise<LlmCompletionResult> {
  const jarvisSettings = await getJarvisSettings();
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

  const sanitizedMessages = redactMessages(options.messages);

  let configuredCount = 0;
  let coolingDownCount = 0;
  let attemptedCount = 0;
  const failureReasons: string[] = [];

  for (const candidate of candidates) {
    if (streamCallbacks?.signal?.aborted) {
      throw new LlmRouterError(
        "Streaming completion aborted by client.",
        "ALL_CANDIDATES_FAILED",
      );
    }

    const apiKey = await resolveCandidateKey(
      candidate.provider as AiProvider,
      options.resolvedKeys,
    );

    if (!apiKey) {
      continue;
    }
    configuredCount++;

    const coolingDown = await isCoolingDown(
      candidate.provider,
      candidate.model,
    );
    if (coolingDown) {
      coolingDownCount++;
      continue;
    }

    attemptedCount++;
    const startTime = performance.now();
    let emittedAnyToken = false;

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
            streamCallbacks.signal,
          )
        : await getOpenAIClient(
            apiKey,
            candidate.baseURL,
          ).chat.completions.create(streamParams, {
            signal: streamCallbacks?.signal,
          });

      let content = "";
      let promptTokens = 0;
      let completionTokens = 0;
      let totalTokens = 0;
      const toolCallAcc = new Map<
        number,
        { id: string; name: string; arguments: string }
      >();

      for await (const chunk of stream) {
        if (chunk.usage) {
          promptTokens = chunk.usage.prompt_tokens ?? promptTokens;
          completionTokens = chunk.usage.completion_tokens ?? completionTokens;
          totalTokens =
            chunk.usage.total_tokens ?? promptTokens + completionTokens;
        }

        const delta = chunk.choices?.[0]?.delta;
        if (!delta) continue;

        if (typeof delta.content === "string" && delta.content.length > 0) {
          emittedAnyToken = true;
          content += delta.content;
          streamCallbacks?.onToken?.(delta.content);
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

      const latencyMs = Math.round(performance.now() - startTime);
      const errObj = err as {
        status?: number;
        statusCode?: number;
        message?: string;
      };
      const statusCode = errObj?.status || errObj?.statusCode || 500;
      const rawMessage = err instanceof Error ? err.message : String(err);

      failureReasons.push(
        `${candidate.provider}/${candidate.model} [HTTP ${statusCode}]: ${rawMessage}`,
      );

      const cooldownSecs = calculateCooldownSeconds(
        candidate.provider,
        statusCode,
        err,
      );
      if (cooldownSecs > 0) {
        await setCooldown(candidate.provider, candidate.model, cooldownSecs);
      }

      recordApiUsage({
        surface: "chat",
        operation: "completion",
        provider: candidate.provider,
        model: candidate.model,
        tier: options.tier,
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs,
        statusCode,
        errorMessage: getSafeErrorCode(statusCode, err),
      });

      // Once tokens were streamed to the UI, switching providers would duplicate or splice replies.
      if (emittedAnyToken) {
        throw new LlmRouterError(
          `Stream interrupted on ${candidate.provider}/${candidate.model}: ${rawMessage}`,
          "ALL_CANDIDATES_FAILED",
          { failureReasons },
        );
      }
    }
  }

  throwExhaustedRouterError(
    configuredCount,
    attemptedCount,
    coolingDownCount,
    failureReasons,
  );
}
