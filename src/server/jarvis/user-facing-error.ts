/**
 * @file user-facing-error.ts
 * @description Maps raw LLM/provider/tool exceptions into concise, honest,
 *              plain-English user responses with zero raw stack traces, HTML entities,
 *              billing URLs, or internal provider diagnostics.
 *
 * @responsibilities
 * - Classify failures cleanly into plain-English guidance (`rate_limit`, `schema_invalid`,
 *   `auth`, `timeout`, `server_5xx`, `no_write_safe`, `unknown`).
 * - Always append `"Nothing was changed."` when `mutated === false`.
 * - Attach a short reference token (`Ref: <shortId>`) and clickable `Retry` ActionChip.
 *
 * @dependencies
 * - node:crypto: randomUUID
 * - src/server/jarvis/formatters/outbound-formatter.ts: RetryTurnActionChip
 * - src/server/jarvis/usage-log.ts: classifyErrorKind, ErrorKind
 *
 * @usedBy
 * - src/server/jarvis/graph/agents/shared.ts
 * - src/server/jarvis/chat-service.ts
 * - src/server/jarvis/telegram-webhook.ts
 * - src/app/api/jarvis/chat/route.ts
 * - src/app/api/jarvis/voice-turn/route.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { randomUUID } from "node:crypto";
import { getUpstashRedisClient } from "./circuit-breaker";
import type { RetryTurnActionChip } from "./formatters/outbound-formatter";
import {
  classifyErrorKind,
  scheduleBackgroundTask,
  type ErrorKind,
} from "./usage-log";

const LOCAL_RETRY_PROMPTS = new Map<string, { prompt: string; exp: number }>();
const RETRY_REDIS_PREFIX = "jarvis:retry:";
const RETRY_TTL_SECONDS = 1800;

export function rememberRetryPrompt(refId: string, prompt: string): void {
  const cleanRef = refId.trim().toUpperCase();
  const cleanPrompt = prompt.trim().slice(0, 500);
  if (!cleanRef || !cleanPrompt) return;

  const now = Date.now();
  for (const [k, v] of LOCAL_RETRY_PROMPTS.entries()) {
    if (v.exp <= now) LOCAL_RETRY_PROMPTS.delete(k);
  }
  if (LOCAL_RETRY_PROMPTS.size >= 200) {
    const oldest = LOCAL_RETRY_PROMPTS.keys().next().value;
    if (oldest) LOCAL_RETRY_PROMPTS.delete(oldest);
  }
  LOCAL_RETRY_PROMPTS.set(cleanRef, {
    prompt: cleanPrompt,
    exp: now + RETRY_TTL_SECONDS * 1000,
  });

  if (
    process.env.NODE_ENV !== "test" &&
    !Boolean(process.env.NODE_TEST_CONTEXT)
  ) {
    scheduleBackgroundTask(
      (async () => {
        const redis = await getUpstashRedisClient().catch(() => null);
        if (!redis) return;
        await redis
          .set(`${RETRY_REDIS_PREFIX}${cleanRef}`, cleanPrompt, {
            ex: RETRY_TTL_SECONDS,
          })
          .catch(() => {});
      })(),
    );
  }
}

export async function readRetryPrompt(refId: string): Promise<string | null> {
  const cleanRef = refId.trim().toUpperCase();
  if (!cleanRef) return null;
  const local = LOCAL_RETRY_PROMPTS.get(cleanRef);
  if (local && local.exp > Date.now()) {
    return local.prompt;
  }
  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis) {
    const val = await redis
      .get<string>(`${RETRY_REDIS_PREFIX}${cleanRef}`)
      .catch(() => null);
    if (typeof val === "string" && val.trim().length > 0) {
      return val.trim();
    }
  }
  return null;
}

export interface UserFacingErrorInput {
  err: unknown;
  mutated?: boolean;
  refId?: string;
  retryPrompt?: string;
  channel?: "web" | "telegram" | "voice";
}

export interface UserFacingErrorResult {
  text: string;
  refId: string;
  errorKind: ErrorKind | "no_write_safe" | "unknown";
  retryChip?: RetryTurnActionChip;
}

function generateShortRefId(): string {
  return randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase();
}

function extractRawStatus(err: unknown): number | undefined {
  if (!err || typeof err !== "object") return undefined;
  const obj = err as {
    status?: unknown;
    statusCode?: unknown;
    response?: { status?: unknown };
  };
  if (typeof obj.status === "number") return obj.status;
  if (typeof obj.statusCode === "number") return obj.statusCode;
  if (typeof obj.response?.status === "number") return obj.response.status;
  return undefined;
}

function explainFailureSentence(
  kind: ErrorKind | "no_write_safe" | "unknown",
  statusCode?: number,
): string {
  if (statusCode === 402) {
    return "An AI provider requires an active API plan or subscription on its dashboard, so JARVIS rotated away.";
  }
  switch (kind) {
    case "no_write_safe":
      return "All write-capable AI models are temporarily busy or cooling down.";
    case "rate_limit":
      return "The AI service hit a temporary rate limit and rotated away.";
    case "schema_invalid":
      return "The AI service rejected a tool format on this request.";
    case "timeout":
      return "The AI service timed out before finishing.";
    case "auth":
      return "The AI service rejected credentials or billing permissions for this provider.";
    case "server_5xx":
      return "The AI provider is temporarily unavailable.";
    case "tool_error":
    case "unknown":
    default:
      return "I couldn't complete that request due to a temporary service issue.";
  }
}

/**
 * Converts any exception into a safe, sanitized user-facing error message.
 * Never leaks raw provider error text, URLs, API keys, or stack traces.
 */
export function toUserFacingError(
  input: UserFacingErrorInput,
): UserFacingErrorResult {
  const refId =
    input.refId?.trim().slice(0, 16).toUpperCase() || generateShortRefId();
  const mutated = input.mutated === true;
  const errName =
    input.err && typeof input.err === "object"
      ? String((input.err as { name?: unknown }).name ?? "")
      : "";
  const statusCode = extractRawStatus(input.err);

  let errorKind: UserFacingErrorResult["errorKind"] = "unknown";
  if (errName === "NoWriteSafeModelError") {
    errorKind = "no_write_safe";
  } else {
    const classified = classifyErrorKind(input.err, statusCode ?? 500);
    if (classified) errorKind = classified;
  }

  const headline = explainFailureSentence(errorKind, statusCode);
  const parts: string[] = [headline];
  if (!mutated) {
    parts.push("Nothing was changed.");
  }

  if (input.channel !== "voice") {
    parts.push(`Ref: ${refId}.`);
  }

  const cleanRetry = input.retryPrompt?.trim();
  const retryChip: RetryTurnActionChip | undefined = cleanRetry
    ? {
        id: `retry_turn:${refId}`,
        kind: "retry_turn",
        label: "Retry",
        retryPrompt: cleanRetry.slice(0, 500),
      }
    : undefined;
  if (retryChip) {
    rememberRetryPrompt(refId, retryChip.retryPrompt);
  }

  return {
    text: parts.join(" "),
    refId,
    errorKind,
    ...(retryChip ? { retryChip } : {}),
  };
}
