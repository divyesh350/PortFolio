/**
 * @file usage-log.ts
 * @description Non-blocking telemetry writer for all outbound API and infra calls.
 *              Uses Next.js `after()` (waitUntil) and request-scoped AsyncLocalStorage
 *              collectors so serverless isolates do not freeze before inserts settle.
 *              Never stores prompts, messages, audio, or secrets.
 *
 * @responsibilities
 * - Persist LlmUsageLog rows safely without blocking chat/voice responses.
 * - Register pending DB write promises with Next.js `after()` or active request collectors.
 * - Provide database-free test hook and avoid opening Postgres pools under `node --test`.
 *
 * @dependencies
 * - node:async_hooks: Request-scoped AsyncLocalStorage collector
 * - next/server: after() waitUntil hook
 * - src/server/db/prisma.ts: Prisma client accessor
 *
 * @usedBy
 * - src/server/jarvis/llm-router.ts
 * - src/server/jarvis/embedding.ts
 * - src/server/jarvis/voice-service.ts
 * - src/server/jarvis/mcp/firecrawl.ts
 * - src/server/jarvis/circuit-breaker.ts
 * - src/server/jarvis/telegram-service.ts
 * - src/app/api/jarvis/chat/route.ts
 * - src/app/api/jarvis/voice-turn/route.ts
 * - src/app/api/cron/jarvis/route.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { AsyncLocalStorage } from "node:async_hooks";
import { after } from "next/server";
import { getPrisma, isPrismaMissingSchemaError } from "@/server/db/prisma";

let llmUsageErrorKindMissing = false;

export const USAGE_SURFACES = [
  "chat",
  "embedding",
  "transcription",
  "tts",
  "search",
  "telegram",
  "qstash",
  "redis",
  "google_workspace",
  "b2",
  "browser",
  "inngest",
] as const;
export type UsageSurface = (typeof USAGE_SURFACES)[number];

export const USAGE_OPERATIONS = [
  "completion",
  "embed",
  "transcribe",
  "synthesize",
  "web_search",
  "scrape_url",
  "send_message",
  "send_voice",
  "tick",
  "cooldown_check",
  "cooldown_set",
  "calendar",
  "gmail",
  "storage",
  "browser_session",
  "inngest_run",
] as const;
export type UsageOperation = (typeof USAGE_OPERATIONS)[number];

export const USAGE_BACKENDS = ["provider", "redis", "memory"] as const;
export type UsageBackend = (typeof USAGE_BACKENDS)[number];

export const ERROR_KINDS = [
  "rate_limit",
  "server_5xx",
  "timeout",
  "auth",
  "schema_invalid",
  "tool_error",
] as const;
export type ErrorKind = (typeof ERROR_KINDS)[number];

/**
 * Classifies an outbound/LLM call failure into one of the canonical v9 `errorKind` buckets.
 * Returns `null` when `statusCode` indicates success (2xx/3xx) and no explicit error text is given.
 */
export function classifyErrorKind(
  errOrMessage: unknown,
  statusCode?: number,
): ErrorKind | null {
  const isFailureStatus =
    typeof statusCode === "number" && (statusCode >= 400 || statusCode === 0);
  const rawMessage =
    errOrMessage instanceof Error
      ? `${errOrMessage.name} ${errOrMessage.message}`
      : typeof errOrMessage === "string"
        ? errOrMessage
        : "";
  const msg = rawMessage.trim();

  if (!isFailureStatus && !msg) {
    return null;
  }

  if (
    statusCode === 401 ||
    statusCode === 402 ||
    statusCode === 403 ||
    /\b(401|402|403)\b|unauthorized|forbidden|invalid.?api.?key|authentication|permission.?denied|payment.?required|need a subscription|subscription|insufficient.?credits?|billing/i.test(
      msg,
    )
  ) {
    return "auth";
  }

  if (
    statusCode === 429 ||
    /\b429\b|rate.?limit|quota|resource_exhausted|too many requests/i.test(msg)
  ) {
    return "rate_limit";
  }

  if (
    statusCode === 408 ||
    statusCode === 504 ||
    /\btimed? ?out\b|\btimeout\b|\babort(ed)?\b|etimedout|econnreset/i.test(msg)
  ) {
    return "timeout";
  }

  if (
    /proto\s*field|cannot\s+start\s+list|function_declarations|tool_use_failed|tool\s+call\s+validation\s+failed|schema|structured.?output|zod|json.?parse|invalid_json|validation/i.test(
      msg,
    )
  ) {
    return "schema_invalid";
  }

  if (/tool.?error|function.?call|tool.?failed|write.?safe/i.test(msg)) {
    return "tool_error";
  }

  if (
    (typeof statusCode === "number" &&
      statusCode >= 500 &&
      statusCode <= 599) ||
    /\b50[0234]\b|service unavailable|bad gateway|overloaded|internal server error/i.test(
      msg,
    )
  ) {
    return "server_5xx";
  }

  return isFailureStatus ? "tool_error" : null;
}

export interface RecordApiUsageInput {
  surface: UsageSurface;
  operation: UsageOperation;
  backend?: UsageBackend;
  provider: string;
  model: string;
  tier?: string;
  agentName?: string;
  thinkingLevel?: string;
  inputTokens?: number;
  outputTokens?: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  latencyMs: number;
  statusCode: number;
  errorKind?: ErrorKind | null;
  errorMessage?: string;
}

const DAILY_COUNTER_PROVIDERS = new Set([
  "groq",
  "gemini",
  "mistral",
  "openrouter",
  "murf",
]);

/**
 * Formats a Date into IST calendar date YYYY-MM-DD for `usage:daily:<provider>:YYYY-MM-DD` keys.
 */
export function getIstDateKey(now: Date = new Date()): string {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: "Asia/Kolkata",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );
  return `${parts.year}-${parts.month}-${parts.day}`;
}

export function getDailyUsageRedisKey(
  provider: string,
  now: Date = new Date(),
): string {
  return `usage:daily:${provider}:${getIstDateKey(now)}`;
}

const usageCollectorStorage = new AsyncLocalStorage<Promise<void>[]>();
let testUsageLogger:
  ((data: RecordApiUsageInput) => void | Promise<void>) | null = null;
let afterSchedulerOverride: ((promise: Promise<void>) => void) | null = null;

/**
 * Runs an async operation inside a collector that captures usage write promises
 * so an outer Next.js `after()` block can await all of them cleanly.
 */
export function runWithUsageCollector<T>(
  collector: Promise<void>[],
  fn: () => Promise<T>,
): Promise<T> {
  return usageCollectorStorage.run(collector, fn);
}

/** @internal test hook to capture usage rows without touching Postgres. */
export function setUsageLoggerForTests(
  logger: ((data: RecordApiUsageInput) => void | Promise<void>) | null,
  afterScheduler?: ((promise: Promise<void>) => void) | null,
): void {
  testUsageLogger = logger;
  afterSchedulerOverride = afterScheduler ?? null;
}

const LLM_ERROR_ALERT_COOLDOWN_KEY = "jarvis:alert:llm_error_rate:1h";
const LLM_ERROR_ALERT_THRESHOLD = 0.1;
const LLM_ERROR_ALERT_MIN_CALLS = 10;

export function shouldTriggerHourlyErrorRateAlert(stats: {
  totalCalls: number;
  errorCalls: number;
}): boolean {
  if (stats.totalCalls < LLM_ERROR_ALERT_MIN_CALLS) return false;
  return stats.errorCalls / stats.totalCalls > LLM_ERROR_ALERT_THRESHOLD;
}

async function maybeAlertHighLlmErrorRate(
  prisma: ReturnType<typeof getPrisma>,
): Promise<void> {
  try {
    const oneHourAgo = new Date(Date.now() - 60 * 60 * 1000);
    let recentRows: Array<{
      statusCode: number;
      provider: string;
      errorKind?: string | null;
    }>;
    if (llmUsageErrorKindMissing) {
      recentRows = await prisma.llmUsageLog.findMany({
        where: {
          surface: "chat",
          createdAt: { gte: oneHourAgo },
        },
        select: {
          statusCode: true,
          provider: true,
        },
        take: 500,
      });
    } else {
      try {
        recentRows = await prisma.llmUsageLog.findMany({
          where: {
            surface: "chat",
            createdAt: { gte: oneHourAgo },
          },
          select: {
            statusCode: true,
            provider: true,
            errorKind: true,
          },
          take: 500,
        });
      } catch (err) {
        if (!isPrismaMissingSchemaError(err)) throw err;
        llmUsageErrorKindMissing = true;
        recentRows = await prisma.llmUsageLog.findMany({
          where: {
            surface: "chat",
            createdAt: { gte: oneHourAgo },
          },
          select: {
            statusCode: true,
            provider: true,
          },
          take: 500,
        });
      }
    }

    const totalCalls = recentRows.length;
    const failedRows = recentRows.filter(
      (r) => r.statusCode < 200 || r.statusCode >= 300,
    );
    if (
      !shouldTriggerHourlyErrorRateAlert({
        totalCalls,
        errorCalls: failedRows.length,
      })
    ) {
      return;
    }

    const { getUpstashRedisClient } = await import("./circuit-breaker");
    const redis = await getUpstashRedisClient().catch(() => null);
    if (redis) {
      const alreadySent = await redis
        .get(LLM_ERROR_ALERT_COOLDOWN_KEY)
        .catch(() => null);
      if (alreadySent) return;
      await redis
        .set(LLM_ERROR_ALERT_COOLDOWN_KEY, "1", { ex: 3600 })
        .catch(() => {});
    }

    const countsByProviderKind = new Map<string, number>();
    for (const row of failedRows) {
      const key = `${row.provider}:${row.errorKind ?? "unknown"}`;
      countsByProviderKind.set(key, (countsByProviderKind.get(key) ?? 0) + 1);
    }
    const topBreakdown = Array.from(countsByProviderKind.entries())
      .sort((a, b) => b[1] - a[1])
      .slice(0, 4)
      .map(([k, count]) => `${k} (${count})`)
      .join(", ");

    const pct = Math.round((failedRows.length / totalCalls) * 1000) / 10;
    const { resolveTelegramConfig } = await import("./provider-secret-service");
    const tgConfig = await resolveTelegramConfig().catch(() => null);
    if (!tgConfig?.chatId) return;

    const { sendTelegramMessage } = await import("./telegram-service");
    await sendTelegramMessage(
      tgConfig.chatId,
      `⚠️ JARVIS LLM Error Alert\n1h error rate: ${pct}% (${failedRows.length}/${totalCalls} calls)\nTop failures: ${topBreakdown || "unspecified"}`,
    ).catch(() => {});
  } catch {
    // Telemetry alert must never throw inside background usage logging
  }
}

async function persistApiUsage(data: RecordApiUsageInput): Promise<void> {
  const tasks: Promise<unknown>[] = [];
  const resolvedErrorKind =
    data.errorKind !== undefined
      ? data.errorKind
      : data.statusCode >= 400 || data.statusCode === 0
        ? classifyErrorKind(data.errorMessage, data.statusCode)
        : null;

  tasks.push(
    (async () => {
      if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_UNPOOLED) {
        return;
      }
      try {
        const prisma = getPrisma();
        const promptTokens = data.promptTokens ?? data.inputTokens ?? 0;
        const completionTokens =
          data.completionTokens ?? data.outputTokens ?? 0;
        const basePayload = {
          surface: data.surface,
          operation: data.operation,
          backend: data.backend ?? "provider",
          provider: data.provider,
          model: data.model,
          tier: data.tier ?? "—",
          agentName: data.agentName ?? null,
          thinkingLevel: data.thinkingLevel ?? null,
          inputTokens: data.inputTokens ?? null,
          outputTokens: data.outputTokens ?? null,
          promptTokens,
          completionTokens,
          totalTokens: data.totalTokens ?? promptTokens + completionTokens,
          latencyMs: data.latencyMs,
          statusCode: data.statusCode,
          errorMessage: data.errorMessage,
        };
        if (llmUsageErrorKindMissing) {
          await prisma.llmUsageLog.create({
            data: basePayload,
            select: { id: true },
          });
        } else {
          try {
            await prisma.llmUsageLog.create({
              data: {
                ...basePayload,
                errorKind: resolvedErrorKind,
              },
              select: { id: true },
            });
          } catch (err) {
            if (!isPrismaMissingSchemaError(err)) throw err;
            llmUsageErrorKindMissing = true;
            await prisma.llmUsageLog.create({
              data: basePayload,
              select: { id: true },
            });
          }
        }

        if (
          data.surface === "chat" &&
          (data.statusCode >= 400 || data.statusCode === 0)
        ) {
          await maybeAlertHighLlmErrorRate(prisma);
        }
      } catch (err) {
        console.error("[JARVIS UsageLog] Failed to record usage:", err);
      }
    })(),
  );

  if (
    (data.backend ?? "provider") === "provider" &&
    DAILY_COUNTER_PROVIDERS.has(data.provider) &&
    data.statusCode > 0
  ) {
    tasks.push(
      (async () => {
        try {
          const { getUpstashRedisClient } = await import("./circuit-breaker");
          const redis = await getUpstashRedisClient();
          if (!redis) return;
          const key = getDailyUsageRedisKey(data.provider);
          const count = await redis.incr(key);
          if (count === 1) {
            await redis.expire(key, 7 * 24 * 60 * 60).catch(() => {});
          }
        } catch {
          // Non-fatal if Redis counter increment fails
        }
      })(),
    );
  }

  await Promise.allSettled(tasks);
}

function scheduleUsagePromise(promise: Promise<void>): void {
  const collector = usageCollectorStorage.getStore();
  if (collector) {
    collector.push(promise);
    return;
  }

  if (afterSchedulerOverride) {
    afterSchedulerOverride(promise);
    return;
  }

  try {
    after(promise);
  } catch {
    // Outside Next.js request scope (e.g. CLI script): insert promise is already running.
  }
}

/**
 * Registers arbitrary background work (e.g. Murf Redis INCRBY, deferred DB writes)
 * with Next.js `after()` or the active request collector so Vercel keeps the isolate alive.
 */
export function scheduleBackgroundTask(promise: Promise<unknown>): void {
  scheduleUsagePromise(
    Promise.resolve(promise)
      .then(() => undefined)
      .catch(() => {}),
  );
}

/**
 * Persists a usage row without blocking the caller, registering with Next.js `after()`
 * or the active request collector so serverless functions stay alive until the write finishes.
 */
export function recordApiUsage(data: RecordApiUsageInput): void {
  if (testUsageLogger) {
    const p = Promise.resolve(testUsageLogger(data)).catch(() => {});
    scheduleUsagePromise(p);
    return;
  }

  if (
    process.env.NODE_ENV === "test" ||
    Boolean(process.env.NODE_TEST_CONTEXT)
  ) {
    return;
  }

  scheduleUsagePromise(persistApiUsage(data));
}
