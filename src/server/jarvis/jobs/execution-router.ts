/**
 * @file execution-router.ts
 * @description Unified 2-Engine Job Execution Router for JARVIS v6 (Upstash QStash + Inngest).
 *              Routes lightweight 15-minute ticks to QStash and heavy multi-step pipelines
 *              (`job_scout`, `memory_compactor`, `brain_ingest`, `self_trainer`) to Inngest,
 *              with Redis monthly quota tracking (`jobs:usage:inngest:<IST YYYY-MM>`) and
 *              automatic failover at >= 85% (42,500 / 50,000 steps) or when unconfigured.
 *
 * @responsibilities
 * - Track monthly Inngest step executions in Singapore Upstash Redis (`65d` TTL).
 * - Automatically fail over from Inngest to bounded inline runs at `>= 42,500` steps or when unconfigured.
 * - Provide a single `dispatchJarvisJob(jobType, payload)` entrypoint for `/api/cron/jarvis`,
 *   `/api/admin/schedules`, `/api/admin/brain/ingest`, `/api/admin/jobs/scout`, and Resume Sync.
 *
 * @dependencies
 * - @/inngest/client: inngest
 * - @/server/db/prisma: getPrisma
 * - ../briefing-dispatcher: executeCronDispatcher
 * - ../circuit-breaker: getUpstashRedisClient
 * - ../cron-log-repository: CronRunEngine
 * - ../jobs/job-scout: runCareerPageJobScout
 * - ../rag/brain-ingest-service: extractDocumentText, fetchGitHubRepoKnowledge, fetchUrlKnowledge, ingestBrainSource, BrainSourceType
 * - ../rag/memory-compactor: runNightlyMemoryCompaction
 * - ../rag/training-compiler: runSelfTrainingCompilation
 * - ../storage/b2-client: getB2ObjectBytes
 * - ../usage-log: getIstDateKey
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 * - src/app/api/admin/schedules/route.ts
 * - src/app/api/admin/brain/ingest/route.ts
 * - src/app/api/admin/jobs/scout/route.ts
 * - src/app/api/admin/resume/[id]/sync/route.ts
 * - src/inngest/functions/*
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { inngest } from "@/inngest/client";
import {
  applyInngestConfigToClient,
  type InngestResolvedConfig,
  resolveInngestConfigCached,
} from "@/server/jarvis/jobs/inngest-secret-service";
import { getPrisma } from "@/server/db/prisma";
import { executeCronDispatcher } from "../briefing-dispatcher";
import { getUpstashRedisClient } from "../circuit-breaker";
import type { CronRunEngine } from "../cron-log-repository";
import {
  extractDocumentText,
  fetchGitHubRepoKnowledge,
  fetchUrlKnowledge,
  ingestBrainSource,
  type BrainSourceType,
} from "../rag/brain-ingest-service";
import { runNightlyMemoryCompaction } from "../rag/memory-compactor";
import { runSelfTrainingCompilation } from "../rag/training-compiler";
import { runBrowserLoginHealthSweep } from "../browser/login-health-service";
import { getB2ObjectBytes } from "../storage/b2-client";
import { getIstDateKey } from "../usage-log";
import { runCareerPageJobScout } from "./job-scout";

export const INNGEST_MONTHLY_STEP_LIMIT = 50_000;
export const INNGEST_FAILOVER_RATIO = 0.85;
export const INNGEST_FAILOVER_STEP_THRESHOLD = Math.floor(
  INNGEST_MONTHLY_STEP_LIMIT * INNGEST_FAILOVER_RATIO,
); // 42,500 steps
export const INNGEST_USAGE_TTL_SECONDS = 65 * 24 * 60 * 60;

export type JarvisBackgroundJobType =
  | "qstash_tick"
  | "job_scout"
  | "memory_compactor"
  | "brain_ingest"
  | "self_trainer"
  | "browser_apply"
  | "browser_login_health";

export const INNGEST_EVENT_MAP: Record<
  Exclude<JarvisBackgroundJobType, "qstash_tick">,
  string
> = {
  job_scout: "jarvis/jobs.scout",
  memory_compactor: "jarvis/brain.compact",
  brain_ingest: "jarvis/brain.ingest",
  self_trainer: "jarvis/training.compile",
  browser_apply: "jarvis/browser.apply",
  browser_login_health: "jarvis/browser.login_health",
};

export interface InngestUsageSnapshot {
  monthKey: string;
  redisKey: string;
  usedSteps: number;
  limit: number;
  failoverThreshold: number;
  percentUsed: number;
  overFailoverLimit: boolean;
  configured: boolean;
}

export interface InngestUsageRedisClient {
  get<TData = unknown>(key: string): Promise<TData | null>;
  incr?(key: string): Promise<number>;
  incrby?(key: string, increment: number): Promise<number>;
  expire(key: string, seconds: number): Promise<unknown>;
}

export interface DispatchJobPayload {
  triggerSource?:
    "qstash" | "manual" | "api" | "resume_sync" | "ingest_threshold";
  forceRun?: boolean;
  istDate?: string;
  windowId?: string;
  nowIso?: string;
  // brain_ingest fields
  sourceType?: BrainSourceType;
  title?: string;
  category?: string;
  isPublic?: boolean;
  b2ObjectKey?: string | null;
  url?: string;
  repoSlug?: string;
  rawText?: string;
  sourceRef?: string | null;
  fileName?: string;
  mimeType?: string;
  placeholderId?: string | null;
  resumeVersion?: number;
}

export interface DispatchJobResult {
  ok: boolean;
  dispatched: boolean;
  jobType: JarvisBackgroundJobType;
  engine: CronRunEngine;
  eventName: string | null;
  eventIds?: string[];
  failoverReason:
    "inngest_unconfigured" | "quota_85_percent" | "inngest_send_error" | null;
  inlineResult?: unknown;
  usage: InngestUsageSnapshot;
}

export interface ExecutionRouterDeps {
  now?: Date;
  redis?: InngestUsageRedisClient | null;
  isConfiguredOverride?: boolean;
  sendEventFn?: (event: {
    name: string;
    data: Record<string, unknown>;
  }) => Promise<{ ids?: string[] } | unknown>;
  runInlineFallbackFn?: (
    jobType: JarvisBackgroundJobType,
    payload: DispatchJobPayload,
    fallbackEngine: CronRunEngine,
  ) => Promise<unknown>;
}

const localInngestStepCounters = new Map<string, number>();

export function getInngestIstMonthKey(now: Date = new Date()): string {
  return getIstDateKey(now).slice(0, 7);
}

export function getInngestUsageRedisKey(now: Date = new Date()): string {
  return `jobs:usage:inngest:${getInngestIstMonthKey(now)}`;
}

export function isInngestConfigured(): boolean {
  return Boolean(
    process.env.INNGEST_EVENT_KEY?.trim() || process.env.INNGEST_DEV === "1",
  );
}

async function resolveRedis(
  override?: InngestUsageRedisClient | null,
): Promise<InngestUsageRedisClient | null> {
  if (override !== undefined) return override;
  if (
    (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) &&
    !process.env.UPSTASH_REDIS_REST_URL
  ) {
    return null;
  }
  return (await getUpstashRedisClient().catch(
    () => null,
  )) as InngestUsageRedisClient | null;
}

export async function getInngestMonthlyUsage(
  deps?: Pick<ExecutionRouterDeps, "now" | "redis" | "isConfiguredOverride">,
): Promise<InngestUsageSnapshot> {
  const now = deps?.now ?? new Date();
  const monthKey = getInngestIstMonthKey(now);
  const redisKey = getInngestUsageRedisKey(now);
  const configured = deps?.isConfiguredOverride ?? isInngestConfigured();

  let usedSteps = localInngestStepCounters.get(redisKey) ?? 0;
  const redis = await resolveRedis(deps?.redis);
  if (redis) {
    try {
      const val = await redis.get<number | string>(redisKey);
      const parsed = typeof val === "number" ? val : Number(val ?? 0);
      if (Number.isFinite(parsed) && parsed >= 0) {
        usedSteps = Math.round(parsed);
      }
    } catch {
      // Fail open to local counter
    }
  }

  const percentUsed =
    Math.round((usedSteps / INNGEST_MONTHLY_STEP_LIMIT) * 1000) / 10;

  return {
    monthKey,
    redisKey,
    usedSteps,
    limit: INNGEST_MONTHLY_STEP_LIMIT,
    failoverThreshold: INNGEST_FAILOVER_STEP_THRESHOLD,
    percentUsed,
    overFailoverLimit: usedSteps >= INNGEST_FAILOVER_STEP_THRESHOLD,
    configured,
  };
}

export async function incrementInngestStepUsage(
  stepCount = 1,
  deps?: Pick<ExecutionRouterDeps, "now" | "redis">,
): Promise<number> {
  const delta = Math.max(1, Math.round(stepCount));
  const now = deps?.now ?? new Date();
  const redisKey = getInngestUsageRedisKey(now);

  const nextLocal = (localInngestStepCounters.get(redisKey) ?? 0) + delta;
  localInngestStepCounters.set(redisKey, nextLocal);

  const redis = await resolveRedis(deps?.redis);
  if (!redis) return nextLocal;

  try {
    let updated = nextLocal;
    if (typeof redis.incrby === "function") {
      updated = await redis.incrby(redisKey, delta);
    } else if (typeof redis.incr === "function") {
      for (let i = 0; i < delta; i++) {
        updated = await redis.incr(redisKey);
      }
    }
    if (updated <= delta) {
      await redis.expire(redisKey, INNGEST_USAGE_TTL_SECONDS).catch(() => {});
    }
    return updated;
  } catch {
    return nextLocal;
  }
}

async function runDefaultInlineFallback(
  jobType: JarvisBackgroundJobType,
  payload: DispatchJobPayload,
  fallbackEngine: CronRunEngine,
): Promise<unknown> {
  switch (jobType) {
    case "qstash_tick":
      return executeCronDispatcher({
        windowId: payload.windowId,
        now: payload.nowIso ? new Date(payload.nowIso) : new Date(),
      });

    case "job_scout":
      return runCareerPageJobScout({
        forceRun: Boolean(payload.forceRun),
        engine: fallbackEngine,
      });

    case "memory_compactor":
      return runNightlyMemoryCompaction({
        engine: fallbackEngine,
      });

    case "self_trainer":
      return runSelfTrainingCompilation({
        engine: fallbackEngine,
        forceRun: Boolean(payload.forceRun),
      });

    case "browser_apply":
      return { queuedForWorker: true };

    case "browser_login_health":
      return runBrowserLoginHealthSweep();

    case "brain_ingest": {
      const sourceType = payload.sourceType ?? "text";
      const category = payload.category ?? "career";
      const isPublic = Boolean(payload.isPublic);
      let rawText = payload.rawText ?? "";
      let title = payload.title ?? "Knowledge Entry";
      let sourceRef = payload.sourceRef ?? null;

      if (!rawText.trim()) {
        if (sourceType === "file" && payload.b2ObjectKey) {
          const buffer = await getB2ObjectBytes(payload.b2ObjectKey);
          rawText = await extractDocumentText({
            buffer,
            fileName: payload.fileName || title,
            mimeType: payload.mimeType || "text/plain",
          });
        } else if (sourceType === "url" && payload.url) {
          const scraped = await fetchUrlKnowledge(payload.url);
          rawText = scraped.content;
          title = payload.title || scraped.title;
          sourceRef = scraped.sourceRef;
        } else if (sourceType === "github" && payload.repoSlug) {
          const repo = await fetchGitHubRepoKnowledge(payload.repoSlug);
          rawText = repo.content;
          title = payload.title || repo.title;
          sourceRef = repo.sourceRef;
        }
      }

      const ingested = await ingestBrainSource({
        sourceType,
        title,
        sourceRef,
        b2ObjectKey: payload.b2ObjectKey ?? null,
        ingestStatus: "ready",
        rawText,
        category,
        isPublic,
      });

      if (payload.placeholderId) {
        await getPrisma()
          .knowledgeEmbedding.delete({ where: { id: payload.placeholderId } })
          .catch(() => {});
      }

      return ingested;
    }
  }
}

/**
 * Central 2-engine dispatcher routing lightweight QStash pulses vs heavy Inngest pipelines
 * with automatic 85% (42,500-step) monthly quota failover.
 */
export async function dispatchJarvisJob(
  jobType: JarvisBackgroundJobType,
  payload: DispatchJobPayload = {},
  deps?: ExecutionRouterDeps,
): Promise<DispatchJobResult> {
  let resolvedCfg: InngestResolvedConfig | null = null;
  let dbCanSend: boolean;
  if (deps?.isConfiguredOverride !== undefined) {
    dbCanSend = deps.isConfiguredOverride;
  } else {
    try {
      resolvedCfg = await resolveInngestConfigCached();
      dbCanSend = resolvedCfg.canSend;
    } catch {
      dbCanSend = isInngestConfigured();
    }
  }

  const usage = await getInngestMonthlyUsage({
    ...deps,
    isConfiguredOverride: dbCanSend,
  });

  if (jobType === "qstash_tick") {
    const inlineResult = deps?.runInlineFallbackFn
      ? await deps.runInlineFallbackFn("qstash_tick", payload, "qstash")
      : await runDefaultInlineFallback("qstash_tick", payload, "qstash");
    return {
      ok: true,
      dispatched: true,
      jobType,
      engine: "qstash",
      eventName: null,
      failoverReason: null,
      inlineResult,
      usage,
    };
  }

  const eventName = INNGEST_EVENT_MAP[jobType];
  const fallbackEngine: CronRunEngine =
    payload.triggerSource === "qstash" ? "qstash" : "manual";

  let failoverReason: DispatchJobResult["failoverReason"] = null;
  if (!usage.configured) {
    failoverReason = "inngest_unconfigured";
  } else if (usage.overFailoverLimit) {
    failoverReason = "quota_85_percent";
  }

  if (!failoverReason) {
    try {
      const eventData: Record<string, unknown> = {
        ...payload,
        istDate: payload.istDate ?? getIstDateKey(deps?.now ?? new Date()),
      };
      const sendRes = deps?.sendEventFn
        ? await deps.sendEventFn({ name: eventName, data: eventData })
        : await (async () => {
            try {
              const cfg = resolvedCfg ?? (await resolveInngestConfigCached());
              applyInngestConfigToClient(inngest, cfg);
            } catch {
              // Fail open — env-sourced keys still work
            }
            return inngest.send({ name: eventName, data: eventData });
          })();

      const eventIds =
        sendRes &&
        typeof sendRes === "object" &&
        "ids" in sendRes &&
        Array.isArray((sendRes as { ids?: unknown }).ids)
          ? (sendRes as { ids: unknown[] }).ids.filter(
              (id): id is string => typeof id === "string",
            )
          : undefined;

      return {
        ok: true,
        dispatched: true,
        jobType,
        engine: "inngest",
        eventName,
        eventIds,
        failoverReason: null,
        usage,
      };
    } catch (err) {
      console.warn(
        `[ExecutionRouter] Inngest send failed for ${eventName}, failing over inline:`,
        err,
      );
      import("../usage-log")
        .then(({ recordApiUsage }) =>
          recordApiUsage({
            surface: "inngest",
            operation: "inngest_run",
            backend: "provider",
            provider: "inngest",
            model: eventName,
            latencyMs: 0,
            statusCode: 500,
            errorMessage:
              err instanceof Error ? err.message : "Inngest send failed",
          }),
        )
        .catch(() => {});
      failoverReason = "inngest_send_error";
    }
  }

  const inlineResult = deps?.runInlineFallbackFn
    ? await deps.runInlineFallbackFn(jobType, payload, fallbackEngine)
    : await runDefaultInlineFallback(jobType, payload, fallbackEngine);

  return {
    ok: true,
    dispatched: true,
    jobType,
    engine: fallbackEngine,
    eventName,
    failoverReason,
    inlineResult,
    usage,
  };
}
