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
import { getPrisma } from "@/server/db/prisma";

export const USAGE_SURFACES = [
  "chat",
  "embedding",
  "transcription",
  "tts",
  "search",
  "telegram",
  "qstash",
  "redis",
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
] as const;
export type UsageOperation = (typeof USAGE_OPERATIONS)[number];

export const USAGE_BACKENDS = ["provider", "redis", "memory"] as const;
export type UsageBackend = (typeof USAGE_BACKENDS)[number];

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

async function persistApiUsage(data: RecordApiUsageInput): Promise<void> {
  const tasks: Promise<unknown>[] = [];

  tasks.push(
    (async () => {
      try {
        const prisma = getPrisma();
        const promptTokens = data.promptTokens ?? data.inputTokens ?? 0;
        const completionTokens =
          data.completionTokens ?? data.outputTokens ?? 0;
        await prisma.llmUsageLog.create({
          data: {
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
          },
        });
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
