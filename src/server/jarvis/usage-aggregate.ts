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
  agentName?: string | null;
  thinkingLevel?: string | null;
  inputTokens?: number | null;
  outputTokens?: number | null;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  latencyMs: number;
  statusCode: number;
  errorKind?: string | null;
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
  errorKind?: string | null;
  errorMessage: string | null;
}

export interface UsageErrorBreakdownBucket {
  provider: string;
  errorKind: string;
  count: number;
  latestAt: Date;
  sampleMessage: string | null;
}

export interface UsageErrorsBreakdownResult {
  range: UsageRange;
  totalCalls: number;
  totalErrors: number;
  errorRatePct: number;
  aiTotalCalls?: number;
  aiTotalErrors?: number;
  aiErrorRatePct?: number;
  infraTotalCalls?: number;
  infraTotalErrors?: number;
  byProviderAndKind: UsageErrorBreakdownBucket[];
  recentErrors?: UsageRecentEvent[];
}

export interface UsageOverviewTotals {
  aiTokens: number;
  callCount: number;
  errorCount: number;
  aiCallCount?: number;
  aiErrorCount?: number;
  infraCallCount?: number;
  infraErrorCount?: number;
}

export interface ModelUsageBreakdownItem {
  provider: string;
  model: string;
  callCount: number;
  errorCount: number;
  totalTokens: number;
  avgLatencyMs: number;
}

export interface DailyProviderCountItem {
  provider: "gemini" | "groq" | "mistral" | "openrouter" | "murf";
  label: string;
  requestsToday: number;
  softDailyCap: number | null;
  coolingDown?: boolean;
}

export interface DailyEfficiencyStats {
  actualTokens: number;
  baselineTokens: number;
  savingsTokens: number;
  savingsPercent: number;
  autoTurnsToday: number;
}

export interface MurfQuotaOverview {
  usedChars: number;
  monthlyCap: number;
  percentUsed: number;
  warningLevel: "ok" | "amber" | "critical";
}

export interface UsageOverviewResult {
  range: UsageRange;
  rangeStart: Date | null;
  totals: UsageOverviewTotals;
  buckets: UsageBucketStats[];
  modelBreakdown?: ModelUsageBreakdownItem[];
  recent: UsageRecentEvent[];
  dailyProviderCounts?: DailyProviderCountItem[];
  efficiency?: DailyEfficiencyStats;
  murfQuota?: MurfQuotaOverview;
}

export const AI_USAGE_SURFACES = new Set<string>([
  "chat",
  "embedding",
  "transcription",
]);

function effectiveRowTokens(row: UsageLogRow): number {
  if (row.totalTokens > 0) return row.totalTokens;
  const fallbackSum = (row.inputTokens ?? 0) + (row.outputTokens ?? 0);
  if (fallbackSum > 0) return fallbackSum;
  return (row.promptTokens ?? 0) + (row.completionTokens ?? 0);
}

export const LEGACY_TURN_BASELINE_TOKENS = 2500;

/**
 * Computes today's Auto-mode token usage against an uncached full-transcript legacy baseline.
 */
export function computeDailyEfficiencyStats(
  rows: UsageLogRow[],
  autoTurnTraces: Array<{ sharedPrefixTokens?: number }>,
  now: Date = new Date(),
): DailyEfficiencyStats {
  const todayRows = filterRowsByRange(rows, "today", now);
  const autoRows = todayRows.filter(
    (r) =>
      typeof r.agentName === "string" &&
      r.agentName.trim().length > 0 &&
      (r.surface === "chat" || r.surface === "embedding"),
  );

  const actualTokens = autoRows.reduce((sum, r) => {
    const tokens =
      r.totalTokens > 0
        ? r.totalTokens
        : (r.inputTokens ?? 0) + (r.outputTokens ?? 0);
    return sum + Math.max(0, tokens);
  }, 0);

  const fallbackTurnCount = autoRows.filter(
    (r) =>
      r.agentName === "planner" ||
      r.agentName === "VoiceAgent" ||
      r.agentName === "OpsAgent",
  ).length;
  const autoTurnsToday = Math.max(autoTurnTraces.length, fallbackTurnCount);

  if (autoTurnsToday === 0) {
    return {
      actualTokens: 0,
      baselineTokens: 0,
      savingsTokens: 0,
      savingsPercent: 0,
      autoTurnsToday: 0,
    };
  }

  const estimatedBaselineFromTraces =
    autoTurnTraces.length > 0
      ? autoTurnTraces.reduce(
          (sum, t) =>
            sum +
            Math.max(
              LEGACY_TURN_BASELINE_TOKENS,
              Math.round((t.sharedPrefixTokens ?? 320) * 7.5),
            ),
          0,
        )
      : autoTurnsToday * LEGACY_TURN_BASELINE_TOKENS;

  const baselineTokens = Math.max(actualTokens, estimatedBaselineFromTraces);
  const savingsTokens = Math.max(0, baselineTokens - actualTokens);
  const savingsPercent =
    baselineTokens > 0 ? Math.round((savingsTokens / baselineTokens) * 100) : 0;

  return {
    actualTokens,
    baselineTokens,
    savingsTokens,
    savingsPercent,
    autoTurnsToday,
  };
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
      provider: "murf",
      model: "falcon-2.1",
      operation: "synthesize",
      backend: "provider",
      label: "Murf · TTS",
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
      surface: "search",
      provider: "google_places",
      model: "places.searchText",
      operation: "web_search",
      backend: "provider",
      label: "Places · search",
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
    {
      surface: "google_workspace",
      provider: "google",
      model: "calendar-v3",
      operation: "calendar",
      backend: "provider",
      label: "Google · Calendar",
    },
    {
      surface: "google_workspace",
      provider: "google",
      model: "gmail-v1",
      operation: "gmail",
      backend: "provider",
      label: "Google · Gmail",
    },
    {
      surface: "b2",
      provider: "backblaze",
      model: "s3",
      operation: "storage",
      backend: "provider",
      label: "Backblaze B2 · S3",
    },
    {
      surface: "browser",
      provider: "kernel",
      model: "remote_exec",
      operation: "browser_session",
      backend: "provider",
      label: "Kernel · Browser",
    },
    {
      surface: "browser",
      provider: "anchor",
      model: "cdp",
      operation: "browser_session",
      backend: "provider",
      label: "Anchor · Browser",
    },
    {
      surface: "browser",
      provider: "browserless",
      model: "cdp",
      operation: "browser_session",
      backend: "provider",
      label: "Browserless · Browser",
    },
    {
      surface: "inngest",
      provider: "inngest",
      model: "steps",
      operation: "inngest_run",
      backend: "provider",
      label: "Inngest · Steps",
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

export function getIstDayBounds(now: Date): { start: Date; end: Date } {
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

  const aiMatched = filtered.filter((r) => AI_USAGE_SURFACES.has(r.surface));
  const infraMatched = filtered.filter(
    (r) => !AI_USAGE_SURFACES.has(r.surface),
  );
  const aiTokens = aiMatched.reduce((s, r) => s + effectiveRowTokens(r), 0);
  const callCount = filtered.length;
  const errorCount = filtered.filter(
    (r) => !isSuccessStatus(r.statusCode),
  ).length;
  const aiCallCount = aiMatched.length;
  const aiErrorCount = aiMatched.filter(
    (r) => !isSuccessStatus(r.statusCode),
  ).length;
  const infraCallCount = infraMatched.length;
  const infraErrorCount = infraMatched.filter(
    (r) => !isSuccessStatus(r.statusCode),
  ).length;

  const modelAcc = new Map<
    string,
    {
      provider: string;
      model: string;
      callCount: number;
      errorCount: number;
      totalTokens: number;
      latencySum: number;
    }
  >();
  for (const r of aiMatched) {
    const key = `${r.provider}::${r.model}`;
    const existing = modelAcc.get(key) ?? {
      provider: r.provider,
      model: r.model,
      callCount: 0,
      errorCount: 0,
      totalTokens: 0,
      latencySum: 0,
    };
    existing.callCount += 1;
    if (!isSuccessStatus(r.statusCode)) existing.errorCount += 1;
    existing.totalTokens += effectiveRowTokens(r);
    existing.latencySum += Math.max(0, r.latencyMs);
    modelAcc.set(key, existing);
  }
  const modelBreakdown: ModelUsageBreakdownItem[] = Array.from(
    modelAcc.values(),
  )
    .map((m) => ({
      provider: m.provider,
      model: m.model,
      callCount: m.callCount,
      errorCount: m.errorCount,
      totalTokens: m.totalTokens,
      avgLatencyMs:
        m.callCount > 0 ? Math.round(m.latencySum / m.callCount) : 0,
    }))
    .sort(
      (a, b) =>
        b.totalTokens - a.totalTokens ||
        b.callCount - a.callCount ||
        a.model.localeCompare(b.model),
    );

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
      totalTokens: effectiveRowTokens(r),
      latencyMs: r.latencyMs,
      statusCode: r.statusCode,
      errorKind: r.errorKind ?? null,
      errorMessage: r.errorMessage,
    }));

  return {
    range,
    rangeStart: resolveUsageRangeStart(range, now),
    totals: {
      aiTokens,
      callCount,
      errorCount,
      aiCallCount,
      aiErrorCount,
      infraCallCount,
      infraErrorCount,
    },
    buckets,
    modelBreakdown,
    recent,
  };
}

/**
 * Aggregates failed usage logs by `(provider, errorKind)` for the Usage screen error drilldown.
 */
export function aggregateUsageErrors(
  rows: UsageLogRow[],
  range: UsageRange,
  now: Date = new Date(),
): UsageErrorsBreakdownResult {
  const filtered = filterRowsByRange(rows, range, now);
  const totalCalls = filtered.length;
  const failed = filtered.filter((r) => !isSuccessStatus(r.statusCode));
  const totalErrors = failed.length;
  const errorRatePct =
    totalCalls > 0 ? Math.round((totalErrors / totalCalls) * 1000) / 10 : 0;

  const aiFiltered = filtered.filter((r) => AI_USAGE_SURFACES.has(r.surface));
  const infraFiltered = filtered.filter(
    (r) => !AI_USAGE_SURFACES.has(r.surface),
  );
  const aiTotalCalls = aiFiltered.length;
  const aiTotalErrors = aiFiltered.filter(
    (r) => !isSuccessStatus(r.statusCode),
  ).length;
  const aiErrorRatePct =
    aiTotalCalls > 0
      ? Math.round((aiTotalErrors / aiTotalCalls) * 1000) / 10
      : 0;
  const infraTotalCalls = infraFiltered.length;
  const infraTotalErrors = infraFiltered.filter(
    (r) => !isSuccessStatus(r.statusCode),
  ).length;

  const grouped = new Map<string, UsageErrorBreakdownBucket>();
  for (const row of failed) {
    const provider = row.provider || "unknown";
    const errorKind =
      row.errorKind?.trim() ||
      (row.statusCode === 429
        ? "rate_limit"
        : row.statusCode === 401 || row.statusCode === 403
          ? "auth"
          : row.statusCode === 408 || row.statusCode === 504
            ? "timeout"
            : row.statusCode >= 500
              ? "server_5xx"
              : "tool_error");
    const key = `${provider}::${errorKind}`;
    const existing = grouped.get(key);
    if (!existing) {
      grouped.set(key, {
        provider,
        errorKind,
        count: 1,
        latestAt: row.createdAt,
        sampleMessage: row.errorMessage ?? null,
      });
    } else {
      existing.count += 1;
      if (row.createdAt > existing.latestAt) {
        existing.latestAt = row.createdAt;
        if (row.errorMessage) existing.sampleMessage = row.errorMessage;
      }
    }
  }

  const byProviderAndKind = Array.from(grouped.values()).sort(
    (a, b) => b.count - a.count || b.latestAt.getTime() - a.latestAt.getTime(),
  );

  const recentErrors: UsageRecentEvent[] = failed.slice(0, 50).map((row) => ({
    id: row.id,
    createdAt: row.createdAt,
    surface: row.surface,
    provider: row.provider,
    model: row.model,
    operation: row.operation,
    totalTokens: effectiveRowTokens(row),
    latencyMs: row.latencyMs,
    statusCode: row.statusCode,
    errorKind: row.errorKind ?? null,
    errorMessage: row.errorMessage ?? null,
  }));

  return {
    range,
    totalCalls,
    totalErrors,
    errorRatePct,
    aiTotalCalls,
    aiTotalErrors,
    aiErrorRatePct,
    infraTotalCalls,
    infraTotalErrors,
    byProviderAndKind,
    recentErrors,
  };
}
