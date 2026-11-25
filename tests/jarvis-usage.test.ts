/**
 * @file jarvis-usage.test.ts
 * @description Database-free tests for usage aggregation and service health classification.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  aggregateUsageRows,
  computeMedianLatencyMs,
  filterRowsByRange,
  type UsageLogRow,
} from "../src/server/jarvis/usage-aggregate";
import {
  classifyQStashProbeResult,
  classifyRedisProbeResult,
  classifyTelegramProbeResult,
} from "../src/server/jarvis/service-health";
import { getModelsProbeUrl } from "../src/server/jarvis/router-config";

function row(
  partial: Partial<UsageLogRow> & Pick<UsageLogRow, "id">,
): UsageLogRow {
  return {
    surface: "chat",
    operation: "completion",
    backend: "provider",
    provider: "groq",
    model: "openai/gpt-oss-20b",
    tier: "fast",
    promptTokens: 10,
    completionTokens: 5,
    totalTokens: 15,
    latencyMs: 120,
    statusCode: 200,
    errorMessage: null,
    createdAt: new Date(),
    ...partial,
  };
}

describe("JARVIS Usage: aggregation", () => {
  it("sums AI tokens and errors across chat rows", () => {
    const now = new Date("2026-11-25T10:00:00+05:30");
    const rows: UsageLogRow[] = [
      row({
        id: "a",
        createdAt: now,
        totalTokens: 100,
      }),
      row({
        id: "b",
        createdAt: now,
        provider: "gemini",
        surface: "embedding",
        operation: "embed",
        totalTokens: 50,
        statusCode: 500,
      }),
    ];

    const result = aggregateUsageRows(rows, "all", now);
    assert.equal(result.totals.aiTokens, 150);
    assert.equal(result.totals.callCount, 2);
    assert.equal(result.totals.errorCount, 1);
  });

  it("filters IST today window", () => {
    const now = new Date("2026-11-25T18:00:00+05:30");
    const today = new Date("2026-11-25T08:00:00+05:30");
    const yesterday = new Date("2026-11-24T22:00:00+05:30");
    const rows: UsageLogRow[] = [
      row({ id: "today", createdAt: today }),
      row({ id: "yesterday", createdAt: yesterday }),
    ];

    const filtered = filterRowsByRange(rows, "today", now);
    assert.equal(filtered.length, 1);
    assert.equal(filtered[0]!.id, "today");
  });

  it("zero-fills groq bucket when no rows match", () => {
    const now = new Date();
    const result = aggregateUsageRows([], "7d", now);
    const groqChat = result.buckets.find((b) => b.label === "Groq · chat");
    assert.ok(groqChat);
    assert.equal(groqChat.callCount, 0);
    assert.equal(groqChat.totalTokens, 0);
  });

  it("computes median latency across recent usage events", () => {
    const now = new Date();
    const events = [
      {
        id: "1",
        createdAt: now,
        surface: "chat",
        provider: "groq",
        model: "m",
        operation: "completion",
        totalTokens: 10,
        latencyMs: 120,
        statusCode: 200,
        errorMessage: null,
      },
      {
        id: "2",
        createdAt: now,
        surface: "chat",
        provider: "groq",
        model: "m",
        operation: "completion",
        totalTokens: 10,
        latencyMs: 400,
        statusCode: 200,
        errorMessage: null,
      },
      {
        id: "3",
        createdAt: now,
        surface: "chat",
        provider: "groq",
        model: "m",
        operation: "completion",
        totalTokens: 10,
        latencyMs: 220,
        statusCode: 200,
        errorMessage: null,
      },
    ];
    assert.equal(computeMedianLatencyMs(events), 220);
    assert.equal(computeMedianLatencyMs([]), null);
  });
});

describe("JARVIS Usage: models probe URLs", () => {
  it("uses native Mistral /v1/models for health checks", () => {
    assert.equal(
      getModelsProbeUrl("mistral"),
      "https://api.mistral.ai/v1/models",
    );
  });
});

describe("JARVIS Usage: service health classification", () => {
  it("classifies Telegram webhook off", () => {
    assert.equal(
      classifyTelegramProbeResult({
        hasToken: true,
        hasChatId: true,
        getMeOk: true,
        isPublicUrl: true,
        webhookMatches: false,
      }),
      "webhook_off",
    );
  });

  it("classifies QStash local only when token exists on localhost", () => {
    assert.equal(
      classifyQStashProbeResult({
        hasToken: true,
        isPublicUrl: false,
        scheduleActive: false,
      }),
      "local_only",
    );
  });

  it("classifies Redis memory fallback without credentials", () => {
    assert.equal(
      classifyRedisProbeResult({ hasCredentials: false, pingOk: false }),
      "memory_fallback",
    );
  });
});
