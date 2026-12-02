/**
 * @file usage-repository.ts
 * @description Loads LlmUsageLog rows, Redis daily provider counts, Murf monthly quota,
 *              and Auto-mode token efficiency metrics for the admin Overview dashboard.
 */

import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient, isCoolingDown } from "./circuit-breaker";
import { PROVIDER_SOFT_DAILY_CAPS } from "./router/model-factory";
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
