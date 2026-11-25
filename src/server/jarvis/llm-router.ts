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

import { getPrisma } from "@/server/db/prisma";
import {
  calculateCooldownSeconds,
  isCoolingDown,
  setCooldown,
} from "./circuit-breaker";
import { redactMessages } from "./redaction";
import { TIER_ROUTES } from "./router-config";
import { type AiProvider, resolveProviderKey } from "./provider-secret-service";
import {
  LlmRouterError,
  type LlmCompletionOptions,
  type LlmCompletionResult,
} from "./types";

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
 * Asynchronously logs execution telemetry to LlmUsageLog.
 * Never logs prompt text, user identity, or completion contents.
 */
async function logUsageRecord(data: {
  provider: string;
  model: string;
  tier: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  statusCode: number;
  errorMessage?: string;
}): Promise<void> {
  try {
    const prisma = getPrisma();
    await prisma.llmUsageLog.create({
      data: {
        provider: data.provider,
        model: data.model,
        tier: data.tier,
        promptTokens: data.promptTokens,
        completionTokens: data.completionTokens,
        totalTokens: data.totalTokens,
        latencyMs: data.latencyMs,
        statusCode: data.statusCode,
        errorMessage: data.errorMessage,
      },
    });
  } catch (err) {
    console.error("[JARVIS LlmRouter] Failed to record LlmUsageLog:", err);
  }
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

/**
 * Executes an LLM completion across the prioritized provider cascade for the specified tier.
 * Silently fails over to subsequent candidates upon 429/503 rate limits or errors.
 */
export async function executeLlmCompletion(
  options: LlmCompletionOptions,
): Promise<LlmCompletionResult> {
  const candidates = TIER_ROUTES[options.tier];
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
    const apiKey = await resolveProviderKey(candidate.provider as AiProvider);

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

      const completion = await client.chat.completions.create({
        model: candidate.model,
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
        ...(options.tools && options.tools.length > 0
          ? {
              tools:
                options.tools as OpenAI.Chat.Completions.ChatCompletionTool[],
              ...(options.toolChoice
                ? {
                    tool_choice:
                      options.toolChoice as OpenAI.Chat.Completions.ChatCompletionToolChoiceOption,
                  }
                : {}),
            }
          : {}),
      });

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

      // Asynchronously log successful usage without blocking response
      void logUsageRecord({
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
      void logUsageRecord({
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
