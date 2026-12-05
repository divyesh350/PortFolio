/**
 * @file jarvis-v6-m2.test.ts
 * @description Milestone 2 unit tests for Project JARVIS v6 Inngest single-deploy,
 *              src/proxy.ts auth matcher bypass for /api/inngest, 2-engine QStash +
 *              Inngest execution router with 85% (42,500 step) quota failover, and
 *              the 5-job Scheduled Jobs Hub service.
 *
 * @responsibilities
 * - Verify /api/inngest bypasses src/proxy.ts without redirect or 401 while /admin & /api/admin stay guarded.
 * - Verify IST YYYY-MM Redis key derivation, 65-day TTL expiry, and 85% step threshold failover.
 * - Verify dispatchJarvisJob routing across qstash_tick, job_scout, memory_compactor, brain_ingest, and self_trainer.
 * - Verify loadSchedulesHubData returns 5 system jobs including system:self_trainer and execution engine telemetry.
 *
 * @dependencies
 * - node:test & node:assert/strict
 * - src/proxy.ts
 * - src/server/jarvis/jobs/execution-router.ts
 * - src/server/jarvis/schedules-hub-service.ts
 * - src/app/api/inngest/route.ts
 * - src/inngest/functions/index.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import assert from "node:assert/strict";
import test from "node:test";
import { NextRequest } from "next/server";
import * as inngestRoute from "../src/app/api/inngest/route";
import { inngestFunctions } from "../src/inngest/functions";
import { config as proxyConfig, proxy } from "../src/proxy";
import {
  dispatchJarvisJob,
  getInngestMonthlyUsage,
  getInngestUsageRedisKey,
  incrementInngestStepUsage,
  INNGEST_EVENT_MAP,
  INNGEST_FAILOVER_STEP_THRESHOLD,
  INNGEST_USAGE_TTL_SECONDS,
  type InngestUsageRedisClient,
} from "../src/server/jarvis/jobs/execution-router";
import { loadSchedulesHubData } from "../src/server/jarvis/schedules-hub-service";
import {
  DEFAULT_JOB_SCOUT_CONFIG,
  DEFAULT_SYSTEM_JOB_STATES,
} from "../src/server/jarvis/voice-settings-repository";

function createMockRedis(initial: Record<string, number> = {}): {
  client: InngestUsageRedisClient;
  ttls: Record<string, number>;
  store: Record<string, number>;
} {
  const store: Record<string, number> = { ...initial };
  const ttls: Record<string, number> = {};
  const client: InngestUsageRedisClient = {
    async get<TData = unknown>(key: string): Promise<TData | null> {
      return (key in store ? store[key] : null) as TData | null;
    },
    async incrby(key: string, increment: number): Promise<number> {
      const next = (store[key] ?? 0) + increment;
      store[key] = next;
      return next;
    },
    async expire(key: string, seconds: number): Promise<unknown> {
      ttls[key] = seconds;
      return 1;
    },
  };
  return { client, ttls, store };
}

test("proxy matcher and handler exclude /api/inngest while guarding /admin and /api/admin", async () => {
  assert.ok(Array.isArray(proxyConfig.matcher));
  assert.equal(
    proxyConfig.matcher.some((pattern) => pattern.includes("inngest")),
    false,
    "/api/inngest must remain strictly outside proxy matcher",
  );

  const inngestReq = new NextRequest("http://localhost:3000/api/inngest", {
    method: "POST",
  });
  const inngestRes = await proxy(inngestReq);
  assert.equal(inngestRes.status, 200);
  assert.equal(inngestRes.headers.get("location"), null);
  assert.equal(inngestRes.headers.get("x-middleware-next"), "1");

  const unauthAdminApi = await proxy(
    new NextRequest("http://localhost:3000/api/admin/schedules"),
  );
  assert.equal(unauthAdminApi.status, 401);

  const unauthAdminPage = await proxy(
    new NextRequest("http://localhost:3000/admin/schedules"),
  );
  assert.equal(unauthAdminPage.status, 307);
  assert.match(
    unauthAdminPage.headers.get("location") ?? "",
    /\/admin\/login$/,
  );
});

test("inngest route serves GET/POST/PUT with maxDuration=60 and registers all core + v10 functions", () => {
  assert.equal(inngestRoute.maxDuration, 60);
  assert.equal(typeof inngestRoute.GET, "function");
  assert.equal(typeof inngestRoute.POST, "function");
  assert.equal(typeof inngestRoute.PUT, "function");
  assert.ok(inngestFunctions.length >= 5);
});

test("Inngest monthly usage Redis key follows IST month boundary with 65-day TTL and 85% failover detection", async () => {
  // 2026-11-30 19:00 UTC is 2026-12-01 00:30 IST
  const istBoundary = new Date("2026-11-30T19:00:00.000Z");
  const expectedKey = "jobs:usage:inngest:2026-12";
  assert.equal(getInngestUsageRedisKey(istBoundary), expectedKey);

  const mock = createMockRedis();
  const afterIncr = await incrementInngestStepUsage(3, {
    now: istBoundary,
    redis: mock.client,
  });
  assert.equal(afterIncr, 3);
  assert.equal(mock.store[expectedKey], 3);
  assert.equal(mock.ttls[expectedKey], INNGEST_USAGE_TTL_SECONDS);
  assert.equal(INNGEST_USAGE_TTL_SECONDS, 65 * 24 * 60 * 60);

  mock.store[expectedKey] = INNGEST_FAILOVER_STEP_THRESHOLD - 1; // 42,499
  const underLimit = await getInngestMonthlyUsage({
    now: istBoundary,
    redis: mock.client,
    isConfiguredOverride: true,
  });
  assert.equal(underLimit.overFailoverLimit, false);
  assert.equal(underLimit.failoverThreshold, 42_500);

  mock.store[expectedKey] = INNGEST_FAILOVER_STEP_THRESHOLD; // 42,500 (85%)
  const atLimit = await getInngestMonthlyUsage({
    now: istBoundary,
    redis: mock.client,
    isConfiguredOverride: true,
  });
  assert.equal(atLimit.overFailoverLimit, true);
  assert.equal(atLimit.percentUsed, 85);
});

test("execution router dispatches qstash_tick to QStash and heavy jobs to Inngest with 85% & error failover", async () => {
  const now = new Date("2026-11-28T03:00:00.000Z");
  const key = getInngestUsageRedisKey(now);

  // 1. qstash_tick always runs directly under qstash engine
  const qstashRes = await dispatchJarvisJob(
    "qstash_tick",
    { triggerSource: "qstash" },
    {
      now,
      redis: createMockRedis({ [key]: 100 }).client,
      isConfiguredOverride: true,
      runInlineFallbackFn: async (jobType, _payload, engine) => ({
        jobType,
        engine,
      }),
    },
  );
  assert.equal(qstashRes.engine, "qstash");
  assert.equal(qstashRes.eventName, null);
  assert.equal(qstashRes.failoverReason, null);

  // 2. Heavy jobs route to Inngest when configured and < 42,500 steps
  for (const jobType of [
    "job_scout",
    "memory_compactor",
    "brain_ingest",
    "self_trainer",
  ] as const) {
    const sentEvents: Array<{ name: string; data: Record<string, unknown> }> =
      [];
    const res = await dispatchJarvisJob(
      jobType,
      { triggerSource: "qstash" },
      {
        now,
        redis: createMockRedis({ [key]: 120 }).client,
        isConfiguredOverride: true,
        sendEventFn: async (event) => {
          sentEvents.push(event);
          return { ids: [`evt_${jobType}`] };
        },
        runInlineFallbackFn: async () => {
          throw new Error(
            "Inline fallback should not run when Inngest is healthy",
          );
        },
      },
    );
    assert.equal(res.engine, "inngest");
    assert.equal(res.eventName, INNGEST_EVENT_MAP[jobType]);
    assert.deepEqual(res.eventIds, [`evt_${jobType}`]);
    assert.equal(res.failoverReason, null);
    assert.equal(sentEvents.length, 1);
    assert.equal(sentEvents[0]?.name, INNGEST_EVENT_MAP[jobType]);
  }

  // 3. >= 42,500 steps triggers quota_85_percent failover to inline runner
  let inlineCalled = 0;
  const quotaFailoverRes = await dispatchJarvisJob(
    "self_trainer",
    { triggerSource: "qstash" },
    {
      now,
      redis: createMockRedis({ [key]: 42_500 }).client,
      isConfiguredOverride: true,
      sendEventFn: async () => {
        throw new Error("sendEventFn must not be called past 85% quota");
      },
      runInlineFallbackFn: async (_jobType, _payload, fallbackEngine) => {
        inlineCalled += 1;
        return { fallbackEngine };
      },
    },
  );
  assert.equal(inlineCalled, 1);
  assert.equal(quotaFailoverRes.engine, "qstash");
  assert.equal(quotaFailoverRes.failoverReason, "quota_85_percent");

  // 4. Unconfigured Inngest fails over cleanly with manual engine when triggered via UI
  const unconfiguredRes = await dispatchJarvisJob(
    "memory_compactor",
    { triggerSource: "manual" },
    {
      now,
      redis: createMockRedis({ [key]: 0 }).client,
      isConfiguredOverride: false,
      runInlineFallbackFn: async (_jobType, _payload, fallbackEngine) => ({
        fallbackEngine,
      }),
    },
  );
  assert.equal(unconfiguredRes.engine, "manual");
  assert.equal(unconfiguredRes.failoverReason, "inngest_unconfigured");

  // 5. Inngest send error fails over seamlessly to inline run
  const errorFailoverRes = await dispatchJarvisJob(
    "job_scout",
    { triggerSource: "qstash" },
    {
      now,
      redis: createMockRedis({ [key]: 10 }).client,
      isConfiguredOverride: true,
      sendEventFn: async () => {
        throw new Error("Transient Inngest 503");
      },
      runInlineFallbackFn: async () => ({ recovered: true }),
    },
  );
  assert.equal(errorFailoverRes.engine, "qstash");
  assert.equal(errorFailoverRes.failoverReason, "inngest_send_error");
});

test("loadSchedulesHubData returns all 5 system jobs including self_trainer and execution engine telemetry", async () => {
  const now = new Date("2026-11-28T09:00:00.000Z"); // 14:30 IST on 2026-11-28
  const hub = await loadSchedulesHubData({
    now,
    getSettings: async () => ({
      id: "default",
      activeVoiceProvider: "edge",
      activeVoiceId: "en-IN-NeerjaExpressiveNeural",
      voiceCallAutoSend: false,
      modelPreferences: null,
      orchestrationMode: "auto",
      maxParallelAgents: 4,
      ragTopK: 5,
      murfMonthlyCharCap: 100_000,
      reserveMurfForLiveCall: true,
      pairedEdgeVoiceId: "en-IN-NeerjaExpressiveNeural",
      systemJobStates: {
        ...DEFAULT_SYSTEM_JOB_STATES,
        selfTrainerPaused: true,
      },
      jobScoutConfig: DEFAULT_JOB_SCOUT_CONFIG,
      updatedAt: now,
    }),
    listWindows: async () => [],
    listPendingReminders: async () => [],
    listLogs: async () => ({
      latestByJobKey: {
        "system:self_trainer": {
          id: "log_1",
          jobKey: "system:self_trainer",
          jobKind: "system",
          engine: "inngest",
          status: "ok",
          summary: "Compiled v4",
          latencyMs: 1420,
          ranAt: now,
        },
      },
      recentLogs: [
        {
          id: "log_tick_1",
          jobKey: "system:qstash_tick",
          jobKind: "system",
          engine: "qstash",
          status: "ok",
          summary: "Pulse ok",
          latencyMs: 120,
          ranAt: now,
        },
        {
          id: "log_1",
          jobKey: "system:self_trainer",
          jobKind: "system",
          engine: "inngest",
          status: "ok",
          summary: "Compiled v4",
          latencyMs: 1420,
          ranAt: now,
        },
      ],
    }),
    getInngestUsage: async () => ({
      monthKey: "2026-11",
      redisKey: "jobs:usage:inngest:2026-11",
      usedSteps: 1234,
      limit: 50_000,
      failoverThreshold: 42_500,
      percentUsed: 2.5,
      overFailoverLimit: false,
      configured: true,
    }),
  });

  assert.equal(hub.systemJobs.length, 5);
  const selfTrainer = hub.systemJobs.find(
    (j) => j.jobKey === "system:self_trainer",
  );
  assert.ok(selfTrainer);
  assert.equal(selfTrainer.engine, "inngest");
  assert.equal(selfTrainer.pauseSettingKey, "selfTrainerPaused");
  assert.equal(selfTrainer.isPaused, true);
  assert.equal(selfTrainer.lastSummary, "Compiled v4");

  assert.equal(hub.executionEngines.qstashDailyPulseCount, 1);
  assert.equal(hub.executionEngines.inngest.usedSteps, 1234);
  assert.equal(hub.telemetry.activeCount, 4);
  assert.equal(hub.telemetry.pausedCount, 1);
});
