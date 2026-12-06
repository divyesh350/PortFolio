/**
 * @file jarvis-v10-usage-overview.test.ts
 * @description P1 verification suite covering extended USAGE_SURFACES telemetry,
 *              aggregation for Google Workspace / B2 / Inngest / Browser surfaces, and
 *              pure `buildThirdPartyApiTelemetry` construction for `/admin/usage`.
 *
 * @responsibilities
 * - Verify `aggregateUsageRows` tracks `google_workspace`, `b2`, `browser`, `inngest`.
 * - Verify `buildThirdPartyApiTelemetry` includes all 12 external integrations & quotas.
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - src/server/jarvis/usage-aggregate
 * - src/server/jarvis/usage-repository
 * - src/server/jarvis/usage-log
 *
 * @usedBy
 * - `pnpm test` CI suite
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { AIMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import { RunnableLambda } from "@langchain/core/runnables";
import {
  aggregateUsageErrors,
  aggregateUsageRows,
  type UsageLogRow,
} from "../src/server/jarvis/usage-aggregate";
import { USAGE_SURFACES } from "../src/server/jarvis/usage-log";
import {
  buildThirdPartyApiTelemetry,
  mergeModelQuotaSnapshotsFromDb,
} from "../src/server/jarvis/usage-repository";
import {
  createRoutedChatModel,
  type RoutedInvocationMeta,
} from "../src/server/jarvis/router/model-factory";

describe("JARVIS v10 P1 — Complete API Telemetry & Usage Hub", () => {
  it("tracks all third-party surfaces in USAGE_SURFACES and aggregateUsageRows", () => {
    for (const expectedSurface of [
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
    ] as const) {
      assert.ok(USAGE_SURFACES.includes(expectedSurface));
    }

    const now = new Date("2026-12-04T10:00:00Z");
    const rows: UsageLogRow[] = [
      {
        id: "u1",
        surface: "google_workspace",
        operation: "calendar",
        backend: "provider",
        provider: "google",
        model: "calendar-v3",
        tier: "—",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs: 120,
        statusCode: 200,
        errorMessage: null,
        createdAt: now,
      },
      {
        id: "u2",
        surface: "b2",
        operation: "storage",
        backend: "provider",
        provider: "backblaze",
        model: "s3",
        tier: "—",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs: 210,
        statusCode: 200,
        errorMessage: null,
        createdAt: now,
      },
      {
        id: "u3",
        surface: "browser",
        operation: "browser_session",
        backend: "provider",
        provider: "kernel",
        model: "remote_exec",
        tier: "—",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs: 1400,
        statusCode: 500,
        errorKind: "server_5xx",
        errorMessage: "Kernel timeout",
        createdAt: now,
      },
    ];

    const overview = aggregateUsageRows(rows, "7d", now);
    const calBucket = overview.buckets.find(
      (b) =>
        b.key.surface === "google_workspace" && b.key.operation === "calendar",
    );
    const b2Bucket = overview.buckets.find((b) => b.key.surface === "b2");
    const kernelBucket = overview.buckets.find(
      (b) => b.key.surface === "browser" && b.key.provider === "kernel",
    );

    assert.equal(calBucket?.callCount, 1);
    assert.equal(b2Bucket?.callCount, 1);
    assert.equal(kernelBucket?.errorCount, 1);

    const apis = buildThirdPartyApiTelemetry({
      overview,
      inngestUsage: {
        usedSteps: 12_000,
        limit: 50_000,
        failoverThreshold: 42_500,
        configured: true,
      },
      services: [
        {
          id: "google_workspace",
          name: "Google Workspace",
          state: "live",
          detail: "OAuth active",
        },
        { id: "b2", name: "B2", state: "live", detail: "Connected" },
      ],
    });

    assert.ok(apis.some((a) => a.id === "google_calendar" && a.calls === 1));
    assert.ok(apis.some((a) => a.id === "backblaze_b2" && a.calls === 1));
    assert.ok(
      apis.some(
        (a) =>
          a.id === "inngest" &&
          a.quotaUsed === 12_000 &&
          a.quotaLimit === 50_000,
      ),
    );
    assert.ok(
      apis.some(
        (a) =>
          a.id === "browser_providers" &&
          a.errors === 1 &&
          a.status === "degraded",
      ),
    );
  });

  it("separates AI calls/errors from infra ticks, computes modelBreakdown, and hydrates quota snapshots from DB rows", async () => {
    const now = new Date("2026-12-05T10:00:00Z");
    const qstashTicks: UsageLogRow[] = Array.from({ length: 72 }, (_, i) => ({
      id: `q_${i}`,
      surface: "qstash",
      operation: "tick",
      backend: "provider",
      provider: "qstash",
      model: "jarvis-cron",
      tier: "—",
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      latencyMs: 30,
      statusCode: 200,
      errorMessage: "dispatched=0",
      createdAt: new Date(now.getTime() - i * 60_000),
    }));

    const aiRows: UsageLogRow[] = [
      {
        id: "c1",
        surface: "chat",
        operation: "completion",
        backend: "provider",
        provider: "groq",
        model: "openai/gpt-oss-120b",
        tier: "ops",
        promptTokens: 800,
        completionTokens: 200,
        totalTokens: 1000,
        latencyMs: 650,
        statusCode: 200,
        errorMessage: null,
        createdAt: new Date(now.getTime() - 10_000),
      },
      {
        id: "c2",
        surface: "chat",
        operation: "completion",
        backend: "provider",
        provider: "groq",
        model: "openai/gpt-oss-120b",
        tier: "ops",
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        latencyMs: 420,
        statusCode: 400,
        errorKind: "schema_invalid",
        errorMessage: "SCHEMA_INVALID:listCalendarEvents",
        createdAt: new Date(now.getTime() - 5_000),
      },
    ];

    const combined = [...qstashTicks, ...aiRows];
    const overview = aggregateUsageRows(combined, "today", now);
    const errors = aggregateUsageErrors(combined, "today", now);

    assert.equal(overview.totals.callCount, 74);
    assert.equal(overview.totals.aiCallCount, 2);
    assert.equal(overview.totals.aiErrorCount, 1);
    assert.equal(overview.totals.infraCallCount, 72);
    assert.equal(overview.totals.aiTokens, 1000);
    assert.equal(overview.modelBreakdown?.[0]?.model, "openai/gpt-oss-120b");
    assert.equal(overview.modelBreakdown?.[0]?.callCount, 2);
    assert.equal(overview.modelBreakdown?.[0]?.errorCount, 1);

    assert.equal(errors.aiTotalCalls, 2);
    assert.equal(errors.aiTotalErrors, 1);
    assert.equal(errors.aiErrorRatePct, 50);

    const hydrated = mergeModelQuotaSnapshotsFromDb(
      [
        {
          provider: "groq",
          model: "openai/gpt-oss-120b",
          label: "Groq GPT-OSS 120B",
          writeSafe: true,
          used: { tpm: 0, rpm: 0, rpd: 0, tpd: 0 },
          limits: {
            tpmLimit: 8000,
            rpmLimit: 30,
            rpdLimit: 1000,
            tpdLimit: 200000,
          },
          utilization: { tpmPct: 0, rpmPct: 0, rpdPct: 0, tpdPct: 0 },
          wouldRotate: false,
          blockReason: null,
        },
      ],
      aiRows,
      now,
    );

    assert.equal(hydrated[0]?.used.rpd, 2);
    assert.equal(hydrated[0]?.used.tpd, 1000);
    assert.equal(hydrated[0]?.used.rpm, 2);
    assert.equal(hydrated[0]?.used.tpm, 1000);
    assert.equal(hydrated[0]?.utilization.tpmPct, 12.5);

    const metas: RoutedInvocationMeta[] = [];
    const routed = await createRoutedChatModel("ops", {
      agentName: "OpsAgent",
      requireWriteSafe: true,
      resolvedKeys: {
        gemini: "AIzaFake",
        groq: null,
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      onMeta: (m) => metas.push(m),
      buildCandidateModelFn: () =>
        RunnableLambda.from(
          async () =>
            new AIMessage({
              content: "Recovered plan",
              response_metadata: {
                tokenUsage: {
                  promptTokens: 300,
                  completionTokens: 45,
                  totalTokens: 345,
                },
              },
            }),
        ) as unknown as BaseChatModel,
    });

    await routed.model.invoke("Plan");
    assert.equal(metas[0]?.totalTokens, 345);
  });
});
