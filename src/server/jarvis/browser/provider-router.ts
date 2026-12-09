/**
 * @file provider-router.ts
 * @description Smart cost/affinity/budget router across Kernel (`remote_exec`),
 *              Anchor (`cdp`), Browserless (`cdp`), and Local Indian-IP Chromium (`cdp`).
 *              Enforces kill-switch blocking, 85% monthly budget caps, 15-minute
 *              circuit breakers, site affinity, and per-site provider pins.
 *
 * @responsibilities
 * - Score and select the best `BrowserProviderId` + `BrowserExecutionMode`.
 * - Track monthly cost (`spentMicros`), consecutive failures, and 15-min breakers.
 * - Emit `recordApiUsage({ surface: "browser", operation: "browser_session" })`.
 * - Manage `BrowserProviderConfig` persistence and status views.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ../usage-log: getIstDateKey, recordApiUsage
 * - ./providers
 *
 * @usedBy
 * - src/inngest/functions/browser-apply.ts
 * - src/app/api/admin/browser/providers/route.ts
 * - tests/jarvis-v10-browser-router.test.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { getPrisma } from "@/server/db/prisma";
import { getIstDateKey, recordApiUsage } from "../usage-log";
import { getJarvisSettings } from "../voice-settings-repository";
import {
  BROWSER_PROVIDER_ADAPTERS,
  BROWSER_PROVIDER_IDS,
  type BrowserExecutionMode,
  type BrowserProviderId,
  type BrowserProviderStrategy,
} from "./providers";

export const BROWSER_BUDGET_CUTOFF_RATIO = 0.85;
export const BROWSER_PROVIDER_BREAKER_MS = 15 * 60 * 1000;

export interface ProviderConfigState {
  provider: BrowserProviderId;
  enabled: boolean;
  priority: number;
  monthlyBudgetMicros: number;
  spentMicros: number;
  monthKey: string | null;
  lastLatencyMs: number | null;
  breakerUntil: Date | null;
  failureCount: number;
}

export interface SelectBrowserProviderInput {
  site: string;
  strategy?: BrowserProviderStrategy;
  perSitePin?: BrowserProviderId | "smart" | null;
  requiredMode?: BrowserExecutionMode | "any";
  killSwitch?: boolean;
  configs: Partial<Record<BrowserProviderId, ProviderConfigState>>;
  configuredMap: Partial<Record<BrowserProviderId, boolean>>;
  siteAffinityProvider?: BrowserProviderId | null;
  now?: Date;
}

export interface SelectedBrowserProviderResult {
  provider: BrowserProviderId;
  executionMode: BrowserExecutionMode;
  reason: string;
  skipped: Array<{ provider: BrowserProviderId; reason: string }>;
}

const DEFAULT_PRIORITIES: Record<BrowserProviderId, number> = {
  kernel: 10,
  anchor: 20,
  browserless: 30,
  local: 40,
};

function currentMonthKey(now: Date): string {
  return getIstDateKey(now).slice(0, 7);
}

/**
 * Pure deterministic browser provider selector enforcing kill switch, 85% monthly
 * budget headroom, 15m breaker windows, strategy overrides, driver fit, and affinity.
 */
export function selectBrowserProvider(
  input: SelectBrowserProviderInput,
): SelectedBrowserProviderResult | null {
  const now = input.now ?? new Date();
  const strategy = input.strategy ?? "smart";
  const requiredMode = input.requiredMode ?? "any";
  const monthKey = currentMonthKey(now);
  const skipped: Array<{ provider: BrowserProviderId; reason: string }> = [];

  if (input.killSwitch && strategy !== "local_only") {
    for (const p of ["kernel", "anchor", "browserless"] as const) {
      skipped.push({ provider: p, reason: "kill_switch_enabled" });
    }
  }

  const eligible: Array<{
    provider: BrowserProviderId;
    executionMode: BrowserExecutionMode;
    score: number;
    reason: string;
  }> = [];

  for (const provider of BROWSER_PROVIDER_IDS) {
    if (input.killSwitch && provider !== "local") {
      continue;
    }

    if (strategy === "local_only" && provider !== "local") {
      skipped.push({ provider, reason: "local_only_strategy" });
      continue;
    }

    if (!input.configuredMap[provider]) {
      skipped.push({ provider, reason: "unconfigured" });
      continue;
    }

    const cfg = input.configs[provider];
    if (cfg && !cfg.enabled) {
      skipped.push({ provider, reason: "disabled" });
      continue;
    }

    if (
      cfg?.breakerUntil &&
      new Date(cfg.breakerUntil).getTime() > now.getTime()
    ) {
      skipped.push({ provider, reason: "breaker_open" });
      continue;
    }

    if (cfg && cfg.monthlyBudgetMicros > 0 && provider !== "local") {
      const sameMonth = !cfg.monthKey || cfg.monthKey === monthKey;
      const spent = sameMonth ? cfg.spentMicros : 0;
      if (spent / cfg.monthlyBudgetMicros >= BROWSER_BUDGET_CUTOFF_RATIO) {
        skipped.push({ provider, reason: "budget_85pct_cap" });
        continue;
      }
    }

    const caps = BROWSER_PROVIDER_ADAPTERS[provider].capabilities;
    if (requiredMode !== "any" && !caps.supportedModes.includes(requiredMode)) {
      skipped.push({ provider, reason: `mode_${requiredMode}_unsupported` });
      continue;
    }

    const chosenMode: BrowserExecutionMode =
      requiredMode === "any" ? caps.defaultMode : requiredMode;

    // Lower score = higher preference (ascending sort)
    let score = cfg?.priority ?? DEFAULT_PRIORITIES[provider];

    if (
      input.perSitePin &&
      input.perSitePin !== "smart" &&
      provider === input.perSitePin
    ) {
      score -= 1000;
    }

    if (
      (strategy === "kernel_first" && provider === "kernel") ||
      (strategy === "anchor_first" && provider === "anchor") ||
      (strategy === "browserless_first" && provider === "browserless")
    ) {
      score -= 500;
    }

    if (input.siteAffinityProvider && provider === input.siteAffinityProvider) {
      score -= 80;
    }

    // Prefer serverless remote_exec on smart default when healthy
    if (strategy === "smart" && chosenMode === "remote_exec") {
      score -= 40;
    }

    // Indian job portals slightly boost Indian-IP local worker if Indian IP needed & healthy
    if (
      strategy === "smart" &&
      (input.site === "naukri" ||
        input.site === "instahyre" ||
        input.site === "hirist") &&
      caps.indianIpCapable
    ) {
      score -= 10;
    }

    const reasonParts: string[] = [`strategy=${strategy}`];
    if (input.perSitePin && input.perSitePin === provider) {
      reasonParts.push("site_pin");
    }
    if (input.siteAffinityProvider === provider) {
      reasonParts.push("affinity");
    }
    reasonParts.push(`mode=${chosenMode}`);

    eligible.push({
      provider,
      executionMode: chosenMode,
      score,
      reason: reasonParts.join(","),
    });
  }

  eligible.sort((a, b) => a.score - b.score);
  const winner = eligible[0];
  if (!winner) return null;

  return {
    provider: winner.provider,
    executionMode: winner.executionMode,
    reason: winner.reason,
    skipped,
  };
}

/**
 * Loads DB provider configs + key readiness + per-site affinity and selects the next provider.
 */
export async function routeBrowserProvider(options: {
  site: string;
  requiredMode?: BrowserExecutionMode | "any";
}): Promise<SelectedBrowserProviderResult | null> {
  const prisma = getPrisma();
  const [settings, rows, siteCfg, lastSuccessSession, keyChecks] =
    await Promise.all([
      getJarvisSettings().catch(() => null),
      prisma.browserProviderConfig.findMany().catch(() => []),
      prisma.browserSiteConfig
        .findUnique({ where: { site: options.site } })
        .catch(() => null),
      prisma.browserSession
        .findFirst({
          where: { site: options.site, status: "submitted" },
          orderBy: { endedAt: "desc" },
          select: { provider: true },
        })
        .catch(() => null),
      Promise.all(
        BROWSER_PROVIDER_IDS.map(
          async (id) =>
            [id, await BROWSER_PROVIDER_ADAPTERS[id].isConfigured()] as const,
        ),
      ),
    ]);

  const configs: Partial<Record<BrowserProviderId, ProviderConfigState>> = {};
  for (const r of rows) {
    if (BROWSER_PROVIDER_IDS.includes(r.provider as BrowserProviderId)) {
      const id = r.provider as BrowserProviderId;
      configs[id] = {
        provider: id,
        enabled: r.enabled,
        priority: r.priority,
        monthlyBudgetMicros: r.monthlyBudgetMicros,
        spentMicros: r.spentMicros,
        monthKey: r.monthKey,
        lastLatencyMs: r.lastLatencyMs,
        breakerUntil: r.breakerUntil,
        failureCount: r.failureCount,
      };
    }
  }

  const configuredMap: Partial<Record<BrowserProviderId, boolean>> = {};
  for (const [id, ok] of keyChecks) {
    configuredMap[id] = ok;
  }

  const perSiteRaw = siteCfg?.provider;
  const perSitePin =
    perSiteRaw && BROWSER_PROVIDER_IDS.includes(perSiteRaw as BrowserProviderId)
      ? (perSiteRaw as BrowserProviderId)
      : perSiteRaw === "smart"
        ? "smart"
        : null;

  const strategy =
    ((settings as { browserProviderStrategy?: string } | null)
      ?.browserProviderStrategy as BrowserProviderStrategy | undefined) ??
    "smart";

  const affinity =
    lastSuccessSession?.provider &&
    BROWSER_PROVIDER_IDS.includes(
      lastSuccessSession.provider as BrowserProviderId,
    )
      ? (lastSuccessSession.provider as BrowserProviderId)
      : null;

  return selectBrowserProvider({
    site: options.site,
    strategy,
    perSitePin,
    requiredMode: options.requiredMode ?? "any",
    killSwitch: settings?.browserKillSwitch ?? false,
    configs,
    configuredMap,
    siteAffinityProvider: affinity,
  });
}

/**
 * Updates latency, monthly cost (`spentMicros`), 15-min breaker state, and telemetry.
 */
export async function recordBrowserProviderOutcome(input: {
  provider: BrowserProviderId;
  executionMode: BrowserExecutionMode;
  ok: boolean;
  latencyMs: number;
  costMicros?: number;
  errorMessage?: string;
}): Promise<void> {
  const now = new Date();
  const monthKey = currentMonthKey(now);

  recordApiUsage({
    surface: "browser",
    operation: "browser_session",
    backend: "provider",
    provider: input.provider,
    model: input.executionMode,
    latencyMs: Math.max(0, Math.round(input.latencyMs)),
    statusCode: input.ok ? 200 : 500,
    errorMessage: input.ok ? undefined : input.errorMessage?.slice(0, 200),
  });

  if (!process.env.DATABASE_URL && !process.env.DATABASE_URL_UNPOOLED) {
    return;
  }

  try {
    const prisma = getPrisma();
    const existing = await prisma.browserProviderConfig.findUnique({
      where: {
        tenantId_provider: { tenantId: "default", provider: input.provider },
      },
    });

    const isSameMonth = !existing?.monthKey || existing.monthKey === monthKey;
    const prevSpent = isSameMonth ? (existing?.spentMicros ?? 0) : 0;
    const nextSpent =
      prevSpent + Math.max(0, Math.round(input.costMicros ?? 0));
    const nextFailures = input.ok ? 0 : (existing?.failureCount ?? 0) + 1;
    const tripBreaker = !input.ok && nextFailures >= 2;

    await prisma.browserProviderConfig.upsert({
      where: {
        tenantId_provider: { tenantId: "default", provider: input.provider },
      },
      create: {
        provider: input.provider,
        enabled: true,
        priority: DEFAULT_PRIORITIES[input.provider],
        monthlyBudgetMicros: 5_000_000,
        spentMicros: nextSpent,
        monthKey,
        lastLatencyMs: Math.round(input.latencyMs),
        lastFailureAt: input.ok ? null : now,
        breakerUntil: tripBreaker
          ? new Date(now.getTime() + BROWSER_PROVIDER_BREAKER_MS)
          : null,
        failureCount: nextFailures,
      },
      update: {
        spentMicros: nextSpent,
        monthKey,
        lastLatencyMs: Math.round(input.latencyMs),
        ...(input.ok
          ? { failureCount: 0, breakerUntil: null }
          : {
              failureCount: nextFailures,
              lastFailureAt: now,
              ...(tripBreaker
                ? {
                    breakerUntil: new Date(
                      now.getTime() + BROWSER_PROVIDER_BREAKER_MS,
                    ),
                  }
                : {}),
            }),
      },
    });
  } catch (err) {
    console.warn("[BrowserProviderRouter] Failed recording outcome:", err);
  }
}

export async function listBrowserProviderStatuses() {
  const prisma = getPrisma();
  const [rows, keyChecks] = await Promise.all([
    prisma.browserProviderConfig.findMany().catch(() => []),
    Promise.all(
      BROWSER_PROVIDER_IDS.map(
        async (id) =>
          [id, await BROWSER_PROVIDER_ADAPTERS[id].isConfigured()] as const,
      ),
    ),
  ]);
  const byId = new Map(rows.map((r) => [r.provider, r]));
  const configMap = new Map(keyChecks);

  return BROWSER_PROVIDER_IDS.map((id) => {
    const row = byId.get(id);
    const caps = BROWSER_PROVIDER_ADAPTERS[id].capabilities;
    const budgetMicros = row?.monthlyBudgetMicros ?? 5_000_000;
    const spentMicros = row?.spentMicros ?? 0;
    return {
      provider: id,
      label: caps.label,
      configured: Boolean(configMap.get(id)),
      enabled: row?.enabled ?? true,
      priority: row?.priority ?? DEFAULT_PRIORITIES[id],
      supportedModes: caps.supportedModes,
      defaultMode: caps.defaultMode,
      serverlessCapable: caps.serverlessCapable,
      indianIpCapable: caps.indianIpCapable,
      monthlyBudgetMicros: budgetMicros,
      spentMicros,
      budgetUsedPct:
        budgetMicros > 0
          ? Math.min(100, Math.round((spentMicros / budgetMicros) * 100))
          : 0,
      lastLatencyMs: row?.lastLatencyMs ?? null,
      breakerUntil: row?.breakerUntil?.toISOString() ?? null,
      failureCount: row?.failureCount ?? 0,
    };
  });
}
