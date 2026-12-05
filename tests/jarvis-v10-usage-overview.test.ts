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
import {
  aggregateUsageRows,
  type UsageLogRow,
} from "../src/server/jarvis/usage-aggregate";
import { USAGE_SURFACES } from "../src/server/jarvis/usage-log";
import { buildThirdPartyApiTelemetry } from "../src/server/jarvis/usage-repository";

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
});
