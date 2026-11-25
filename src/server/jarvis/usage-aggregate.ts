/**
 * @file usage-aggregate.ts
 * @description Pure aggregation helpers for LlmUsageLog rows (no database I/O).
 */

import type { UsageBackend, UsageOperation, UsageSurface } from "./usage-log";

export type UsageRange = "today" | "7d" | "all";

export interface UsageLogRow {
  id: string;
  surface: string;
  operation: string;
  backend: string;
  provider: string;
  model: string;
  tier: string;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  statusCode: number;
  errorMessage: string | null;
  createdAt: Date;
}

export interface UsageBucketKey {
  surface: UsageSurface;
  provider: string;
  model: string;
  operation: UsageOperation;
  backend: UsageBackend;
}

export interface UsageBucketStats {
  key: UsageBucketKey;
  label: string;
  callCount: number;
  errorCount: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  avgLatencyMs: number;
  lastCallAt: Date | null;
}

export interface UsageRecentEvent {
  id: string;
  createdAt: Date;
  surface: string;
  provider: string;
  model: string;
  operation: string;
  totalTokens: number;
  latencyMs: number;
  statusCode: number;
  errorMessage: string | null;
}

export interface UsageOverviewTotals {
  aiTokens: number;
  callCount: number;
  errorCount: number;
}

export interface UsageOverviewResult {
  range: UsageRange;
  rangeStart: Date | null;
  totals: UsageOverviewTotals;
  buckets: UsageBucketStats[];
  recent: UsageRecentEvent[];
}

const IST_TIMEZONE = "Asia/Kolkata";

export const USAGE_BUCKET_TEMPLATES: Array<UsageBucketKey & { label: string }> =
  [
    {
      surface: "chat",
      provider: "groq",
      model: "*",
      operation: "completion",
      backend: "provider",
      label: "Groq · chat",
    },
    {
      surface: "chat",
      provider: "gemini",
      model: "*",
      operation: "completion",
      backend: "provider",
      label: "Gemini · chat",
    },
    {
      surface: "chat",
      provider: "mistral",
      model: "*",
      operation: "completion",
      backend: "provider",
      label: "Mistral · chat",
    },
    {
      surface: "chat",
      provider: "openrouter",
      model: "*",
      operation: "completion",
      backend: "provider",
      label: "OpenRouter · chat",
    },
    {
      surface: "embedding",
      provider: "gemini",
      model: "*",
      operation: "embed",
      backend: "provider",
      label: "Gemini · embeddings",
    },
    {
      surface: "transcription",
      provider: "groq",
      model: "whisper-large-v3-turbo",
      operation: "transcribe",
      backend: "provider",
      label: "Groq · Whisper",
    },
    {
      surface: "tts",
      provider: "elevenlabs",
      model: "eleven_flash_v2_5",
      operation: "synthesize",
      backend: "provider",
      label: "ElevenLabs · TTS",
    },
    {
      surface: "tts",
      provider: "edge-tts",
      model: "en-US-ChristopherNeural",
      operation: "synthesize",
      backend: "provider",
      label: "Edge-TTS",
    },
    {
      surface: "search",
      provider: "firecrawl",
      model: "firecrawl_search",
      operation: "web_search",
      backend: "provider",
      label: "Firecrawl · search",
    },
    {
      surface: "search",
      provider: "firecrawl",
      model: "firecrawl_scrape",
      operation: "scrape_url",
      backend: "provider",
      label: "Firecrawl · scrape",
    },
    {
      surface: "telegram",
      provider: "telegram",
      model: "sendMessage",
      operation: "send_message",
      backend: "provider",
      label: "Telegram · message",
    },
    {
      surface: "telegram",
      provider: "telegram",
      model: "sendVoice",
      operation: "send_voice",
      backend: "provider",
      label: "Telegram · voice",
    },
    {
      surface: "qstash",
      provider: "qstash",
      model: "jarvis-cron",
      operation: "tick",
      backend: "provider",
      label: "QStash · cron tick",
    },
    {
      surface: "redis",
      provider: "upstash",
      model: "*",
      operation: "cooldown_check",
      backend: "redis",
      label: "Redis · cooldown check",
    },
    {
      surface: "redis",
      provider: "upstash",
      model: "*",
      operation: "cooldown_set",
      backend: "redis",
      label: "Redis · cooldown set",
    },
    {
      surface: "redis",
      provider: "upstash",
      model: "*",
      operation: "cooldown_check",
      backend: "memory",
      label: "Redis · check (memory)",
    },
    {
      surface: "redis",
      provider: "upstash",
      model: "*",
      operation: "cooldown_set",
      backend: "memory",
      label: "Redis · set (memory)",
    },
  ];

function isSuccessStatus(code: number): boolean {
  return code >= 200 && code <= 299;
}

function rowMatchesTemplate(
  row: UsageLogRow,
  template: UsageBucketKey,
): boolean {
  if (row.surface !== template.surface) return false;
  if (row.provider !== template.provider) return false;
  if (row.operation !== template.operation) return false;
  if (row.backend !== template.backend) return false;
  if (template.model !== "*" && row.model !== template.model) return false;
  return true;
}

function getIstDayBounds(now: Date): { start: Date; end: Date } {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-US", {
      timeZone: IST_TIMEZONE,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    })
      .formatToParts(now)
      .map((p) => [p.type, p.value]),
  );

  const y = parts.year;
  const m = parts.month;
  const d = parts.day;
  const start = new Date(`${y}-${m}-${d}T00:00:00+05:30`);
  const end = new Date(start.getTime() + 24 * 60 * 60 * 1000);
  return { start, end };
}

export function computeMedianLatencyMs(
  rows: UsageRecentEvent[],
): number | null {
  const latencies = rows
    .map((r) => r.latencyMs)
    .filter((ms) => Number.isFinite(ms) && ms > 0)
    .sort((a, b) => a - b);
  if (latencies.length === 0) return null;
  const mid = Math.floor(latencies.length / 2);
  if (latencies.length % 2 === 1) {
    return latencies[mid]!;
  }
  return Math.round((latencies[mid - 1]! + latencies[mid]!) / 2);
}

export function resolveUsageRangeStart(
  range: UsageRange,
  now: Date,
): Date | null {
  if (range === "all") return null;
  if (range === "7d") {
    return new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000);
  }
  return getIstDayBounds(now).start;
}

export function filterRowsByRange(
  rows: UsageLogRow[],
  range: UsageRange,
  now: Date,
): UsageLogRow[] {
  if (range === "all") return rows;
  if (range === "7d") {
    const start = resolveUsageRangeStart(range, now)!;
    return rows.filter((r) => r.createdAt >= start);
  }
  const { start, end } = getIstDayBounds(now);
  return rows.filter((r) => r.createdAt >= start && r.createdAt < end);
}

export function aggregateUsageRows(
  rows: UsageLogRow[],
  range: UsageRange,
  now: Date,
): UsageOverviewResult {
  const filtered = filterRowsByRange(rows, range, now);

  const buckets: UsageBucketStats[] = USAGE_BUCKET_TEMPLATES.map((template) => {
    const matching = filtered.filter((row) =>
      rowMatchesTemplate(row, template),
    );
    const callCount = matching.length;
    const errorCount = matching.filter(
      (r) => !isSuccessStatus(r.statusCode),
    ).length;
    const promptTokens = matching.reduce((s, r) => s + r.promptTokens, 0);
    const completionTokens = matching.reduce(
      (s, r) => s + r.completionTokens,
      0,
    );
    const totalTokens = matching.reduce((s, r) => s + r.totalTokens, 0);
    const avgLatencyMs =
      callCount > 0
        ? Math.round(matching.reduce((s, r) => s + r.latencyMs, 0) / callCount)
        : 0;
    const lastCallAt =
      matching.length > 0
        ? matching.reduce(
            (latest, r) => (r.createdAt > latest ? r.createdAt : latest),
            matching[0]!.createdAt,
          )
        : null;

    return {
      key: {
        surface: template.surface,
        provider: template.provider,
        model: template.model,
        operation: template.operation,
        backend: template.backend,
      },
      label: template.label,
      callCount,
      errorCount,
      promptTokens,
      completionTokens,
      totalTokens,
      avgLatencyMs,
      lastCallAt,
    };
  });

  const aiSurfaces = new Set(["chat", "embedding", "transcription"]);
  const aiTokens = filtered
    .filter((r) => aiSurfaces.has(r.surface))
    .reduce((s, r) => s + r.totalTokens, 0);
  const callCount = filtered.length;
  const errorCount = filtered.filter(
    (r) => !isSuccessStatus(r.statusCode),
  ).length;

  const recent = [...filtered]
    .sort((a, b) => b.createdAt.getTime() - a.createdAt.getTime())
    .slice(0, 20)
    .map((r) => ({
      id: r.id,
      createdAt: r.createdAt,
      surface: r.surface,
      provider: r.provider,
      model: r.model,
      operation: r.operation,
      totalTokens: r.totalTokens,
      latencyMs: r.latencyMs,
      statusCode: r.statusCode,
      errorMessage: r.errorMessage,
    }));

  return {
    range,
    rangeStart: resolveUsageRangeStart(range, now),
    totals: { aiTokens, callCount, errorCount },
    buckets,
    recent,
  };
}
