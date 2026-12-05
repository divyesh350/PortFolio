/**
 * @file usage-repository.ts
 * @description Loads LlmUsageLog rows, Redis daily provider counts, Murf monthly quota,
 *              and Auto-mode token efficiency metrics for the admin Overview dashboard.
 */

import { getPrisma } from "@/server/db/prisma";
import {
  clearCooldown,
  clearSchemaBreaker,
  getCooldownRemainingSeconds,
  getUpstashRedisClient,
  isCoolingDown,
} from "./circuit-breaker";
import { getInngestMonthlyUsage } from "./jobs/execution-router";
import { PROVIDER_SOFT_DAILY_CAPS } from "./router/model-factory";
import {
  getLiveModelQuotaSnapshots,
  TRACKED_QUOTA_MODELS,
  type LiveModelQuotaSnapshot,
} from "./router/quota-rotator";
import { getServiceHealth } from "./service-health";
import {
  aggregateUsageErrors,
  aggregateUsageRows,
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

  const [rows, todayRows, todayMessages, settings, usedMurfChars, redis] =
    await Promise.all([
      prisma.llmUsageLog.findMany({
        where,
        orderBy: { createdAt: "desc" },
        take: range === "all" ? 5000 : 2000,
      }),
      range === "today"
        ? Promise.resolve<UsageLogRow[] | null>(null)
        : prisma.llmUsageLog.findMany({
            where: { createdAt: { gte: istTodayStart } },
            orderBy: { createdAt: "desc" },
            take: 1000,
          }),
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

  const effectiveTodayRows: UsageLogRow[] = todayRows ?? rows;
  const baseOverview = aggregateUsageRows(rows, range, now);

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

  const efficiency = computeDailyEfficiencyStats(
    effectiveTodayRows,
    autoTraces,
    now,
  );

  const dailyProviderCounts: DailyProviderCountItem[] = await Promise.all(
    TRACKED_DAILY_PROVIDERS.map(async (item) => {
      const dbCount = effectiveTodayRows.filter(
        (r) => r.provider === item.provider,
      ).length;
      let redisCount = 0;
      if (redis) {
        try {
          const val = await redis.get<number | string>(
            getDailyUsageRedisKey(item.provider, now),
          );
          const parsed = typeof val === "number" ? val : Number(val ?? 0);
          if (Number.isFinite(parsed) && parsed > 0) {
            redisCount = Math.round(parsed);
          }
        } catch {
          redisCount = 0;
        }
      }
      const coolingDown = await isCoolingDown(
        item.provider,
        item.cooldownModel,
      ).catch(() => false);

      return {
        provider: item.provider,
        label: item.label,
        requestsToday: Math.max(redisCount, dbCount),
        softDailyCap: item.softCap,
        coolingDown,
      };
    }),
  );

  const murfCap = settings?.murfMonthlyCharCap ?? 100000;
  const quota = computeMurfQuotaSnapshot(usedMurfChars, murfCap);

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

  const rows = await prisma.llmUsageLog.findMany({
    where,
    orderBy: { createdAt: "desc" },
    take: range === "all" ? 5000 : 2000,
  });

  return aggregateUsageErrors(rows as UsageLogRow[], range, now);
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

/**
 * Unified `/admin/usage` payload aggregating AI tokens, live TPM/RPD/TPD rotation state,
 * active 429 cooldowns & schema breakers, drillable AI errors, and all 3rd-party APIs.
 */
export async function getUsageObservabilityHubData(options?: {
  range?: string;
}): Promise<UsageObservabilityHubPayload> {
  const range = parseUsageRange(options?.range);
  const now = new Date();

  const [
    overview,
    errors,
    quotaSnapshots,
    inngestUsage,
    health,
    browserProviders,
  ] = await Promise.all([
    getApiUsageOverview(range),
    getApiUsageErrorsBreakdown({ range }),
    getLiveModelQuotaSnapshots(now).catch(() => []),
    getInngestMonthlyUsage().catch(() => null),
    getServiceHealth().catch(() => null),
    import("./browser/provider-router")
      .then((m) => m.listBrowserProviderStatuses())
      .catch(() => []),
  ]);

  const modelQuotas: ModelRotationStateItem[] = await Promise.all(
    quotaSnapshots.map(async (snap) => {
      const cooldownRemainingSeconds = await getCooldownRemainingSeconds(
        snap.provider,
        snap.model,
      ).catch(() => 0);
      return {
        ...snap,
        cooldownRemainingSeconds,
        schemaBreakerActive: false,
      };
    }),
  );

  // Also check Redis for any active deployment-scoped schema breakers matching tracked models
  const redis = await getUpstashRedisClient().catch(() => null);
  if (redis && modelQuotas.length > 0) {
    try {
      const activeKeys = await redis.keys("cooldown:schema:*").catch(() => []);
      if (Array.isArray(activeKeys) && activeKeys.length > 0) {
        for (const item of modelQuotas) {
          item.schemaBreakerActive = activeKeys.some((k) =>
            k.includes(`:${item.provider}:${item.model}:`),
          );
        }
      }
    } catch {
      // Non-fatal
    }
  }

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
