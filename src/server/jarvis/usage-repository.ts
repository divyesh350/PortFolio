/**
 * @file usage-repository.ts
 * @description Loads LlmUsageLog rows, Redis daily provider counts, Murf monthly quota,
 *              and Auto-mode token efficiency metrics for the admin Overview dashboard.
 */

import { getPrisma, isPrismaMissingSchemaError } from "@/server/db/prisma";
import {
  clearCooldown,
  clearSchemaBreaker,
  getCooldownRemainingSecondsBatch,
  getUpstashRedisClient,
  isLocallyCoolingDown,
} from "./circuit-breaker";

const LEGACY_USAGE_LOG_SELECT = {
  id: true,
  surface: true,
  operation: true,
  backend: true,
  provider: true,
  model: true,
  tier: true,
  agentName: true,
  thinkingLevel: true,
  inputTokens: true,
  outputTokens: true,
  promptTokens: true,
  completionTokens: true,
  totalTokens: true,
  latencyMs: true,
  statusCode: true,
  errorMessage: true,
  createdAt: true,
} as const;

let usageLogErrorKindMissing = false;

async function loadUsageLogRows(
  prisma: ReturnType<typeof getPrisma>,
  where: Record<string, unknown>,
  take: number,
): Promise<UsageLogRow[]> {
  if (usageLogErrorKindMissing) {
    const rows = await prisma.llmUsageLog.findMany({
      where,
      select: { ...LEGACY_USAGE_LOG_SELECT },
      orderBy: { createdAt: "desc" },
      take,
    });
    return rows.map((r) => ({ ...r, errorKind: null })) as UsageLogRow[];
  }

  try {
    const rows = await prisma.llmUsageLog.findMany({
      where,
      orderBy: { createdAt: "desc" },
      take,
    });
    return rows as UsageLogRow[];
  } catch (err) {
    if (!isPrismaMissingSchemaError(err)) throw err;
    usageLogErrorKindMissing = true;
    const rows = await prisma.llmUsageLog.findMany({
      where,
      select: { ...LEGACY_USAGE_LOG_SELECT },
      orderBy: { createdAt: "desc" },
      take,
    });
    return rows.map((r) => ({ ...r, errorKind: null })) as UsageLogRow[];
  }
}
import { getInngestMonthlyUsage } from "./jobs/execution-router";
import { PROVIDER_SOFT_DAILY_CAPS } from "./router/model-factory";
import {
  evaluateCandidateQuota,
  getLiveModelQuotaSnapshots,
  getRpdQuotaKey,
  getRpmQuotaKey,
  getTpdQuotaKey,
  getTpmQuotaKey,
  TRACKED_QUOTA_MODELS,
  type LiveModelQuotaSnapshot,
} from "./router/quota-rotator";
import { getServiceHealth } from "./service-health";
import {
  aggregateUsageErrors,
  aggregateUsageRows,
  AI_USAGE_SURFACES,
  computeDailyEfficiencyStats,
  getIstDayBounds,
  type DailyProviderCountItem,
  type UsageErrorsBreakdownResult,
  type UsageLogRow,
  type UsageOverviewResult,
  type UsageRange,
} from "./usage-aggregate";
import { getDailyUsageRedisKey } from "./usage-log";
import { getJarvisSettings } from "./voice-settings-repository";
import {
  computeMurfQuotaSnapshot,
  getMurfMonthlyUsageChars,
} from "./voice/tts-router";

export type {
  DailyEfficiencyStats,
  DailyProviderCountItem,
  MurfQuotaOverview,
  UsageOverviewResult,
  UsageRange,
} from "./usage-aggregate";

function parseUsageRange(value: string | undefined): UsageRange {
  if (value === "today" || value === "all") return value;
  return "7d";
}

const TRACKED_DAILY_PROVIDERS: Array<{
  provider: DailyProviderCountItem["provider"];
  label: string;
  softCap: number | null;
  cooldownModel: string;
}> = [
  {
    provider: "gemini",
    label: "Gemini 4",
    softCap: PROVIDER_SOFT_DAILY_CAPS.gemini,
    cooldownModel: "gemini-4-hydrogen",
  },
  {
    provider: "groq",
    label: "Groq",
    softCap: PROVIDER_SOFT_DAILY_CAPS.groq,
    cooldownModel: "openai/gpt-oss-20b",
  },
  {
    provider: "mistral",
    label: "Mistral",
    softCap: PROVIDER_SOFT_DAILY_CAPS.mistral,
    cooldownModel: "mistral-small-2603",
  },
  {
    provider: "openrouter",
    label: "OpenRouter",
    softCap: PROVIDER_SOFT_DAILY_CAPS.openrouter,
    cooldownModel: "openrouter/free",
  },
  {
    provider: "murf",
    label: "Murf TTS",
    softCap: null,
    cooldownModel: "tts",
  },
];

function buildAutoTraceEfficiency(
  effectiveTodayRows: UsageLogRow[],
  todayMessages: Array<{ metadata: unknown }>,
  now: Date,
) {
  const autoTraces: Array<{ sharedPrefixTokens?: number }> = [];
  for (const msg of todayMessages) {
    const meta = msg.metadata as Record<string, unknown> | null;
    const route = meta?.route as Record<string, unknown> | undefined;
    if (route && route.mode === "auto") {
      autoTraces.push({
        sharedPrefixTokens:
          typeof route.sharedPrefixTokens === "number"
            ? route.sharedPrefixTokens
            : undefined,
      });
    }
  }
  return computeDailyEfficiencyStats(effectiveTodayRows, autoTraces, now);
}

function buildDailyProviderCounts(params: {
  effectiveTodayRows: UsageLogRow[];
  redisDailyCounts: unknown[];
  providerCooldownSeconds: number[];
}): DailyProviderCountItem[] {
  return TRACKED_DAILY_PROVIDERS.map((item, idx) => {
    const dbCount = params.effectiveTodayRows.filter(
      (r) => r.provider === item.provider,
    ).length;
    const rawRedisVal = params.redisDailyCounts[idx];
    const parsedRedis =
      typeof rawRedisVal === "number" ? rawRedisVal : Number(rawRedisVal ?? 0);
    const redisCount =
      Number.isFinite(parsedRedis) && parsedRedis > 0
        ? Math.round(parsedRedis)
        : 0;
    return {
      provider: item.provider,
      label: item.label,
      requestsToday: Math.max(redisCount, dbCount),
      softDailyCap: item.softCap,
      coolingDown: (params.providerCooldownSeconds[idx] ?? 0) > 0,
    };
  });
}

function assembleOverviewFromRows(params: {
  rows: UsageLogRow[];
  effectiveTodayRows: UsageLogRow[];
  range: UsageRange;
  now: Date;
  todayMessages: Array<{ metadata: unknown }>;
  redisDailyCounts: unknown[];
  providerCooldownSeconds: number[];
  murfCap: number;
  usedMurfChars: number;
}): UsageOverviewResult {
  const baseOverview = aggregateUsageRows(
    params.rows,
    params.range,
    params.now,
  );
  const efficiency = buildAutoTraceEfficiency(
    params.effectiveTodayRows,
    params.todayMessages,
    params.now,
  );
  const dailyProviderCounts = buildDailyProviderCounts({
    effectiveTodayRows: params.effectiveTodayRows,
    redisDailyCounts: params.redisDailyCounts,
    providerCooldownSeconds: params.providerCooldownSeconds,
  });
  const quota = computeMurfQuotaSnapshot(params.usedMurfChars, params.murfCap);
  return {
    ...baseOverview,
    dailyProviderCounts,
    efficiency,
    murfQuota: {
      usedChars: quota.usedChars,
      monthlyCap: quota.monthlyCap,
      percentUsed: quota.percentUsed,
      warningLevel: quota.warningLevel,
    },
  };
}

export async function getApiUsageOverview(
  rangeInput?: string,
): Promise<UsageOverviewResult> {
  const range = parseUsageRange(rangeInput);
  const prisma = getPrisma();
  const now = new Date();
  const istTodayStart = getIstDayBounds(now).start;

  const rangeStart =
    range === "today"
      ? istTodayStart
      : range === "7d"
        ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        : null;

  const where = rangeStart ? { createdAt: { gte: rangeStart } } : {};

  const rangeTake = range === "all" ? 5000 : 2000;
  const rows = await loadUsageLogRows(prisma, where, rangeTake);
  const needSeparateTodayQuery = range !== "today" && rows.length >= rangeTake;
  const todayRows = needSeparateTodayQuery
    ? await loadUsageLogRows(
        prisma,
        { createdAt: { gte: istTodayStart } },
        1000,
      )
    : null;

  const [todayMessages, settings, usedMurfChars, redis] = await Promise.all([
    prisma.jarvisMessage
      .findMany({
        where: {
          role: "assistant",
          createdAt: { gte: istTodayStart },
        },
        select: { metadata: true },
        take: 500,
      })
      .catch(() => []),
    getJarvisSettings().catch(() => null),
    getMurfMonthlyUsageChars().catch(() => 0),
    getUpstashRedisClient().catch(() => null),
  ]);

  const effectiveTodayRows: UsageLogRow[] =
    range === "today"
      ? rows
      : (todayRows ??
        rows.filter((r) => new Date(r.createdAt) >= istTodayStart));

  const [redisDailyCounts, providerCooldownSeconds] = await Promise.all([
    redis
      ? redis
          .mget<unknown[]>(
            ...TRACKED_DAILY_PROVIDERS.map((p) =>
              getDailyUsageRedisKey(p.provider, now),
            ),
          )
          .catch(() => [] as unknown[])
      : Promise.resolve([] as unknown[]),
    getCooldownRemainingSecondsBatch(
      TRACKED_DAILY_PROVIDERS.map((p) => ({
        provider: p.provider,
        model: p.cooldownModel,
      })),
    ).catch(() =>
      TRACKED_DAILY_PROVIDERS.map((p) =>
        isLocallyCoolingDown(p.provider, p.cooldownModel) ? 60 : 0,
      ),
    ),
  ]);

  return assembleOverviewFromRows({
    rows,
    effectiveTodayRows,
    range,
    now,
    todayMessages,
    redisDailyCounts,
    providerCooldownSeconds,
    murfCap: settings?.murfMonthlyCharCap ?? 100000,
    usedMurfChars,
  });
}

/**
 * Returns drillable LLM/infra errors grouped by `(provider, errorKind)` for the given window.
 */
export async function getApiUsageErrorsBreakdown(options?: {
  range?: string;
  provider?: string;
}): Promise<UsageErrorsBreakdownResult> {
  const range = parseUsageRange(options?.range);
  const prisma = getPrisma();
  const now = new Date();
  const istTodayStart = getIstDayBounds(now).start;
  const rangeStart =
    range === "today"
      ? istTodayStart
      : range === "7d"
        ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        : null;

  const where = {
    ...(rangeStart ? { createdAt: { gte: rangeStart } } : {}),
    ...(options?.provider?.trim()
      ? { provider: options.provider.trim().toLowerCase() }
      : {}),
  };

  const rows = await loadUsageLogRows(
    prisma,
    where,
    range === "all" ? 5000 : 2000,
  );

  return aggregateUsageErrors(rows, range, now);
}

export interface ThirdPartyApiTelemetryItem {
  id: string;
  name: string;
  category: "voice_tts" | "search" | "google" | "storage" | "infra" | "browser";
  calls: number;
  errors: number;
  avgLatencyMs: number;
  quotaUsed: number | null;
  quotaLimit: number | null;
  quotaUnit: string | null;
  status: "live" | "degraded" | "unconfigured";
  detail: string;
}

export interface ModelRotationStateItem extends LiveModelQuotaSnapshot {
  cooldownRemainingSeconds: number;
  schemaBreakerActive: boolean;
}

export interface UsageObservabilityHubPayload {
  overview: UsageOverviewResult;
  errors: UsageErrorsBreakdownResult;
  modelQuotas: ModelRotationStateItem[];
  thirdPartyApis: ThirdPartyApiTelemetryItem[];
  browserProviders: Array<{
    provider: string;
    label: string;
    configured: boolean;
    budgetUsedPct: number;
    spentMicros: number;
    monthlyBudgetMicros: number;
    lastLatencyMs: number | null;
    breakerUntil: string | null;
  }>;
  recentErrors: UsageErrorsBreakdownResult["recentErrors"];
  generatedAt: string;
}

/**
 * Pure aggregator building complete third-party API rows from `UsageOverviewResult` buckets,
 * service health checks, Murf quota, and Inngest monthly step usage.
 */
export function buildThirdPartyApiTelemetry(params: {
  overview: UsageOverviewResult;
  inngestUsage?: {
    usedSteps: number;
    limit: number;
    failoverThreshold: number;
    configured: boolean;
  } | null;
  services?: Array<{
    id: string;
    name: string;
    state: string;
    detail: string;
  }>;
}): ThirdPartyApiTelemetryItem[] {
  const { overview, inngestUsage, services = [] } = params;
  const serviceMap = new Map(services.map((s) => [s.id, s]));

  const sumBuckets = (
    pred: (b: UsageOverviewResult["buckets"][number]) => boolean,
  ) => {
    const matched = overview.buckets.filter(pred);
    const calls = matched.reduce((s, b) => s + b.callCount, 0);
    const errors = matched.reduce((s, b) => s + b.errorCount, 0);
    const avgLatencyMs =
      calls > 0
        ? Math.round(
            matched.reduce((s, b) => s + b.avgLatencyMs * b.callCount, 0) /
              calls,
          )
        : 0;
    return { calls, errors, avgLatencyMs };
  };

  const healthToStatus = (
    serviceId: string,
    fallback: "live" | "degraded" | "unconfigured",
  ): { status: "live" | "degraded" | "unconfigured"; detail: string } => {
    const svc = serviceMap.get(serviceId);
    if (!svc) return { status: fallback, detail: "Telemetry active" };
    if (svc.state === "live" || svc.state === "keyless") {
      return { status: "live", detail: svc.detail };
    }
    if (svc.state === "degraded") {
      return { status: "degraded", detail: svc.detail };
    }
    return { status: "unconfigured", detail: svc.detail };
  };

  const murfStats = sumBuckets((b) => b.key.provider === "murf");
  const edgeStats = sumBuckets((b) => b.key.provider === "edge-tts");
  const firecrawlStats = sumBuckets((b) => b.key.provider === "firecrawl");
  const placesStats = sumBuckets((b) => b.key.provider === "google_places");
  const gCalStats = sumBuckets(
    (b) =>
      b.key.surface === "google_workspace" && b.key.operation === "calendar",
  );
  const gGmailStats = sumBuckets(
    (b) => b.key.surface === "google_workspace" && b.key.operation === "gmail",
  );
  const b2Stats = sumBuckets((b) => b.key.surface === "b2");
  const redisStats = sumBuckets((b) => b.key.surface === "redis");
  const qstashStats = sumBuckets((b) => b.key.surface === "qstash");
  const inngestStats = sumBuckets((b) => b.key.surface === "inngest");
  const telegramStats = sumBuckets((b) => b.key.surface === "telegram");
  const browserStats = sumBuckets((b) => b.key.surface === "browser");

  const items: ThirdPartyApiTelemetryItem[] = [
    {
      id: "murf",
      name: "Murf Falcon 2.1 TTS",
      category: "voice_tts",
      ...murfStats,
      quotaUsed: overview.murfQuota?.usedChars ?? 0,
      quotaLimit: overview.murfQuota?.monthlyCap ?? 100000,
      quotaUnit: "chars/mo",
      status:
        (overview.murfQuota?.percentUsed ?? 0) >= 96
          ? "degraded"
          : healthToStatus("murf", "live").status,
      detail: `${overview.murfQuota?.usedChars ?? 0}/${overview.murfQuota?.monthlyCap ?? 100000} chars (${overview.murfQuota?.percentUsed ?? 0}%)`,
    },
    {
      id: "edge-tts",
      name: "Microsoft Edge-TTS",
      category: "voice_tts",
      ...edgeStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "unlimited",
      status: "live",
      detail: "Keyless fallback voice engine",
    },
    {
      id: "firecrawl",
      name: "Firecrawl Web & Scrape",
      category: "search",
      ...firecrawlStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "credits",
      ...healthToStatus("firecrawl", "live"),
    },
    {
      id: "google_places",
      name: "Google Places API v1",
      category: "search",
      ...placesStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "calls",
      ...healthToStatus("google_places", "live"),
    },
    {
      id: "google_calendar",
      name: "Google Calendar API v3",
      category: "google",
      ...gCalStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "calls",
      ...healthToStatus("google_workspace", "live"),
    },
    {
      id: "google_gmail",
      name: "Google Gmail API (read/draft)",
      category: "google",
      ...gGmailStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "calls",
      ...healthToStatus("google_workspace", "live"),
    },
    {
      id: "backblaze_b2",
      name: "Backblaze B2 S3 Storage",
      category: "storage",
      ...b2Stats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "ops",
      ...healthToStatus("b2", "live"),
    },
    {
      id: "upstash_redis",
      name: "Upstash Redis REST",
      category: "infra",
      ...redisStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "cmds",
      ...healthToStatus("redis", "live"),
    },
    {
      id: "qstash",
      name: "Upstash QStash Cron",
      category: "infra",
      ...qstashStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "ticks",
      ...healthToStatus("qstash", "live"),
    },
    {
      id: "inngest",
      name: "Inngest Durable Workflows",
      category: "infra",
      ...inngestStats,
      quotaUsed: inngestUsage?.usedSteps ?? 0,
      quotaLimit: inngestUsage?.limit ?? 50000,
      quotaUnit: "steps/mo",
      status: !inngestUsage?.configured
        ? "unconfigured"
        : inngestUsage.usedSteps >= inngestUsage.failoverThreshold
          ? "degraded"
          : "live",
      detail: inngestUsage
        ? `${inngestUsage.usedSteps}/${inngestUsage.limit} steps (85% failover at ${inngestUsage.failoverThreshold})`
        : "Monthly quota counter",
    },
    {
      id: "telegram",
      name: "Telegram Bot API",
      category: "infra",
      ...telegramStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "msgs",
      ...healthToStatus("telegram", "live"),
    },
    {
      id: "browser_providers",
      name: "Browser Automation (Kernel / Anchor / Browserless)",
      category: "browser",
      ...browserStats,
      quotaUsed: null,
      quotaLimit: null,
      quotaUnit: "sessions",
      status: browserStats.errors > 0 ? "degraded" : "live",
      detail: `${browserStats.calls} session calls in window`,
    },
  ];

  return items;
}

function mergeUsageRows(...batches: UsageLogRow[][]): UsageLogRow[] {
  const byId = new Map<string, UsageLogRow>();
  for (const batch of batches) {
    for (const row of batch) {
      if (!byId.has(row.id)) {
        byId.set(row.id, row);
      }
    }
  }
  return Array.from(byId.values()).sort(
    (a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime(),
  );
}

/**
 * Merges Postgres `effectiveTodayRows` into Redis `LiveModelQuotaSnapshot` counters so
 * `/admin/usage` displays accurate RPD/TPD/RPM/TPM even when Upstash Redis is absent or expired.
 */
export function mergeModelQuotaSnapshotsFromDb(
  snapshots: LiveModelQuotaSnapshot[],
  effectiveTodayRows: UsageLogRow[],
  now: Date = new Date(),
): LiveModelQuotaSnapshot[] {
  const oneMinuteAgoMs = now.getTime() - 60_000;

  return snapshots.map((snap) => {
    const dbRows = effectiveTodayRows.filter(
      (r) =>
        AI_USAGE_SURFACES.has(r.surface) &&
        r.provider === snap.provider &&
        r.model === snap.model,
    );
    if (dbRows.length === 0) return snap;

    const rowTokens = (r: UsageLogRow) =>
      Math.max(
        0,
        r.totalTokens > 0
          ? r.totalTokens
          : (r.inputTokens ?? 0) + (r.outputTokens ?? 0),
      );

    const dbRpd = dbRows.length;
    const dbTpd = dbRows.reduce((s, r) => s + rowTokens(r), 0);
    const dbLastMin = dbRows.filter(
      (r) => new Date(r.createdAt).getTime() >= oneMinuteAgoMs,
    );
    const dbRpm = dbLastMin.length;
    const dbTpm = dbLastMin.reduce((s, r) => s + rowTokens(r), 0);

    const mergedMap: Record<string, number> = {
      [getTpmQuotaKey(snap.provider, snap.model, now)]: Math.max(
        snap.used.tpm,
        dbTpm,
      ),
      [getRpmQuotaKey(snap.provider, snap.model, now)]: Math.max(
        snap.used.rpm,
        dbRpm,
      ),
      [getRpdQuotaKey(snap.provider, snap.model, now)]: Math.max(
        snap.used.rpd,
        dbRpd,
      ),
      [getTpdQuotaKey(snap.provider, snap.model, now)]: Math.max(
        snap.used.tpd,
        dbTpd,
      ),
    };

    const evaluated = evaluateCandidateQuota(
      snap.provider,
      snap.model,
      0,
      mergedMap,
      now,
    );

    return {
      ...snap,
      used: evaluated.used,
      limits: evaluated.limits,
      utilization: evaluated.utilization,
      wouldRotate: !evaluated.allowed,
      blockReason: evaluated.blockReason,
    };
  });
}

interface RawTurnFailureRow {
  id: string;
  agentName: string | null;
  provider: string | null;
  model: string | null;
  errorKind: string;
  errorMessage: string | null;
  assistantReply: string | null;
  createdAt: Date;
}

function synthesizeUnmatchedTurnFailures(
  turnFailures: RawTurnFailureRow[],
  usageRows: UsageLogRow[],
): UsageLogRow[] {
  if (turnFailures.length === 0) return [];
  const loggedFailures = usageRows.filter(
    (r) => r.statusCode < 200 || r.statusCode >= 300,
  );
  const synthetic: UsageLogRow[] = [];

  for (const tf of turnFailures) {
    const tfTime = new Date(tf.createdAt).getTime();
    const alreadyLogged = loggedFailures.some((r) => {
      const diff = Math.abs(new Date(r.createdAt).getTime() - tfTime);
      return (
        diff <= 15_000 &&
        (!tf.provider ||
          r.provider === tf.provider ||
          r.provider === "jarvis-router")
      );
    });
    if (alreadyLogged) continue;

    synthetic.push({
      id: `tf:${tf.id}`,
      surface: "chat",
      operation: "completion",
      backend: "provider",
      provider:
        tf.provider && tf.provider !== "unknown"
          ? tf.provider
          : "jarvis-router",
      model:
        tf.model && tf.model !== "unknown" ? tf.model : tf.agentName || "ops",
      tier: "auto",
      agentName: tf.agentName,
      promptTokens: 0,
      completionTokens: 0,
      totalTokens: 0,
      latencyMs: 0,
      statusCode: tf.errorKind === "timeout" ? 504 : 500,
      errorKind: tf.errorKind,
      errorMessage:
        tf.errorMessage?.slice(0, 180) ??
        tf.assistantReply?.slice(0, 180) ??
        "Chat turn failed",
      createdAt: new Date(tf.createdAt),
    });
  }

  return synthetic;
}

/**
 * Unified `/admin/usage` payload aggregating AI tokens, live TPM/RPD/TPD rotation state,
 * active 429 cooldowns & schema breakers, drillable AI errors, and all 3rd-party APIs.
 */
export async function getUsageObservabilityHubData(options?: {
  range?: string;
}): Promise<UsageObservabilityHubPayload> {
  const range = parseUsageRange(options?.range);
  const now = new Date();
  const prisma = getPrisma();
  const istTodayStart = getIstDayBounds(now).start;
  const rangeStart =
    range === "today"
      ? istTodayStart
      : range === "7d"
        ? new Date(now.getTime() - 7 * 24 * 60 * 60 * 1000)
        : null;
  const rangeTake = range === "all" ? 5000 : 2000;

  const healthSoftTimeout = Promise.race([
    getServiceHealth().catch(() => null),
    new Promise<null>((resolve) => setTimeout(() => resolve(null), 1500)),
  ]);

  const [
    rows,
    aiRows,
    errRows,
    turnFailures,
    todayMessages,
    settings,
    usedMurfChars,
    rawQuotaSnapshots,
    inngestUsage,
    health,
    browserProviders,
    redis,
  ] = await Promise.all([
    loadUsageLogRows(
      prisma,
      rangeStart ? { createdAt: { gte: rangeStart } } : {},
      rangeTake,
    ),
    loadUsageLogRows(
      prisma,
      {
        ...(rangeStart ? { createdAt: { gte: rangeStart } } : {}),
        surface: { in: Array.from(AI_USAGE_SURFACES) },
      },
      1000,
    ).catch(() => [] as UsageLogRow[]),
    loadUsageLogRows(
      prisma,
      {
        ...(rangeStart ? { createdAt: { gte: rangeStart } } : {}),
        OR: [{ statusCode: { lt: 200 } }, { statusCode: { gte: 300 } }],
      },
      500,
    ).catch(() => [] as UsageLogRow[]),
    prisma.turnFailure
      .findMany({
        where: {
          ...(rangeStart ? { createdAt: { gte: rangeStart } } : {}),
          rating: null,
        },
        select: {
          id: true,
          agentName: true,
          provider: true,
          model: true,
          errorKind: true,
          errorMessage: true,
          assistantReply: true,
          createdAt: true,
        },
        orderBy: { createdAt: "desc" },
        take: 200,
      })
      .catch(() => [] as RawTurnFailureRow[]),
    prisma.jarvisMessage
      .findMany({
        where: {
          role: "assistant",
          createdAt: { gte: istTodayStart },
        },
        select: { metadata: true },
        take: 500,
      })
      .catch(() => []),
    getJarvisSettings().catch(() => null),
    getMurfMonthlyUsageChars().catch(() => 0),
    getLiveModelQuotaSnapshots(now).catch(() => []),
    getInngestMonthlyUsage().catch(() => null),
    healthSoftTimeout,
    import("./browser/provider-router")
      .then((m) => m.listBrowserProviderStatuses())
      .catch(() => []),
    getUpstashRedisClient().catch(() => null),
  ]);

  const mergedRows = mergeUsageRows(rows, aiRows, errRows);
  const needSeparateToday = range !== "today" && rows.length >= rangeTake;
  const separateTodayRows = needSeparateToday
    ? await loadUsageLogRows(
        prisma,
        { createdAt: { gte: istTodayStart } },
        1000,
      ).catch(() => [] as UsageLogRow[])
    : [];
  const effectiveTodayRows = needSeparateToday
    ? mergeUsageRows(
        separateTodayRows,
        mergedRows.filter((r) => new Date(r.createdAt) >= istTodayStart),
      )
    : mergedRows.filter((r) => new Date(r.createdAt) >= istTodayStart);

  const syntheticTurnFailures = synthesizeUnmatchedTurnFailures(
    turnFailures,
    mergedRows,
  );
  const errors = aggregateUsageErrors(
    syntheticTurnFailures.length > 0
      ? mergeUsageRows(mergedRows, syntheticTurnFailures)
      : mergedRows,
    range,
    now,
  );

  const quotaSnapshots = mergeModelQuotaSnapshotsFromDb(
    rawQuotaSnapshots,
    effectiveTodayRows,
    now,
  );

  const allCooldownRequests = [
    ...TRACKED_DAILY_PROVIDERS.map((p) => ({
      provider: p.provider,
      model: p.cooldownModel,
    })),
    ...quotaSnapshots.map((s) => ({ provider: s.provider, model: s.model })),
  ];

  const [redisDailyCounts, allCooldownSeconds, activeSchemaKeys] =
    await Promise.all([
      redis
        ? redis
            .mget<unknown[]>(
              ...TRACKED_DAILY_PROVIDERS.map((p) =>
                getDailyUsageRedisKey(p.provider, now),
              ),
            )
            .catch(() => [] as unknown[])
        : Promise.resolve([] as unknown[]),
      getCooldownRemainingSecondsBatch(allCooldownRequests).catch(() =>
        allCooldownRequests.map((r) =>
          isLocallyCoolingDown(r.provider, r.model) ? 60 : 0,
        ),
      ),
      redis && quotaSnapshots.length > 0
        ? redis.keys("cooldown:schema:*").catch(() => [] as string[])
        : Promise.resolve([] as string[]),
    ]);

  const overview = assembleOverviewFromRows({
    rows: mergedRows,
    effectiveTodayRows,
    range,
    now,
    todayMessages,
    redisDailyCounts,
    providerCooldownSeconds: allCooldownSeconds.slice(
      0,
      TRACKED_DAILY_PROVIDERS.length,
    ),
    murfCap: settings?.murfMonthlyCharCap ?? 100000,
    usedMurfChars,
  });

  const schemaKeyList = Array.isArray(activeSchemaKeys) ? activeSchemaKeys : [];
  const providerCountOffset = TRACKED_DAILY_PROVIDERS.length;
  const modelQuotas: ModelRotationStateItem[] = quotaSnapshots.map(
    (snap, idx) => ({
      ...snap,
      cooldownRemainingSeconds:
        allCooldownSeconds[providerCountOffset + idx] ?? 0,
      schemaBreakerActive: schemaKeyList.some((k) =>
        k.includes(`:${snap.provider}:${snap.model}:`),
      ),
    }),
  );

  const thirdPartyApis = buildThirdPartyApiTelemetry({
    overview,
    inngestUsage,
    services: health?.services,
  });

  return {
    overview,
    errors,
    modelQuotas,
    thirdPartyApis,
    browserProviders,
    recentErrors: errors.recentErrors ?? [],
    generatedAt: now.toISOString(),
  };
}

/**
 * Resets a model's 429 cooldown and/or deployment-scoped schema breaker from `/admin/usage`.
 */
export async function resetModelCircuitBreakers(input: {
  provider: string;
  model: string;
  kind?: "cooldown" | "schema" | "all";
}): Promise<{ clearedCooldown: boolean; clearedSchemaKeys: number }> {
  const kind = input.kind ?? "all";
  let clearedCooldown = false;
  let clearedSchemaKeys = 0;

  if (kind === "cooldown" || kind === "all") {
    await clearCooldown(input.provider, input.model);
    clearedCooldown = true;
  }

  if (kind === "schema" || kind === "all") {
    const redis = await getUpstashRedisClient().catch(() => null);
    if (redis) {
      try {
        const keys = await redis
          .keys(`cooldown:schema:*:${input.provider}:${input.model}:*`)
          .catch(() => []);
        if (Array.isArray(keys) && keys.length > 0) {
          await redis.del(...keys);
          clearedSchemaKeys = keys.length;
        }
      } catch {
        // Non-fatal
      }
    }
    await clearSchemaBreaker(input.provider, input.model, "none").catch(
      () => {},
    );
  }

  // Ensure tracked model reference stays clean
  if (
    !TRACKED_QUOTA_MODELS.some(
      (m) => m.provider === input.provider && m.model === input.model,
    )
  ) {
    // Still cleared generically above
  }

  return { clearedCooldown, clearedSchemaKeys };
}
