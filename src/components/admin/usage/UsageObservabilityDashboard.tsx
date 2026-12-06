/**
 * @file UsageObservabilityDashboard.tsx
 * @description Monochrome Command Deck observability hub for `/admin/usage`.
 *              Visualizes AI token spend, live TPM/RPM/RPD/TPD model rotation headroom,
 *              deployment-scoped schema & 429 cooldown breakers (with one-click reset),
 *              drillable AI error buckets, and every third-party API / infrastructure quota.
 *
 * @responsibilities
 * - Fetch live `UsageObservabilityHubPayload` from `/api/admin/usage/overview`.
 * - Provide range switching (`today`, `7d`, `all`) and accessible single-row WAI tabs.
 * - Display monochrome metric cards, quota gauges, breaker controls, and semantic tables.
 *
 * @dependencies
 * - react: useCallback, useEffect, useState
 * - lucide-react: Activity, AlertTriangle, Cpu, Plug, RefreshCw, RotateCcw, ShieldCheck
 * - src/components/admin/page-header: PageHeader
 * - src/components/ui/button: Button
 * - src/components/ui/card: Card
 * - src/server/jarvis/usage-repository: UsageObservabilityHubPayload, UsageRange
 *
 * @usedBy
 * - src/app/admin/(dashboard)/usage/page.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import {
  Activity,
  AlertTriangle,
  Cpu,
  Plug,
  RefreshCw,
  RotateCcw,
  ShieldCheck,
} from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { cn } from "@/lib/cn";
import { apiFetchJson, apiMutateJson } from "@/lib/http/api-client";
import type {
  ModelRotationStateItem,
  ThirdPartyApiTelemetryItem,
  UsageObservabilityHubPayload,
  UsageRange,
} from "@/server/jarvis/usage-repository";
import {
  formatCompactNumber,
  QuotaProgressBar,
  RANGE_OPTIONS,
  StatusPill,
  TAB_ITEMS,
  type UsageTabId,
} from "./usage-ui-parts";

async function fetchUsageOverview(
  selectedRange: UsageRange,
  signal?: AbortSignal,
): Promise<UsageObservabilityHubPayload> {
  return apiFetchJson<UsageObservabilityHubPayload>(
    `/api/admin/usage/overview?range=${encodeURIComponent(selectedRange)}`,
    { signal },
  );
}

export function UsageObservabilityDashboard() {
  const [range, setRange] = useState<UsageRange>("7d");
  const [activeTab, setActiveTab] = useState<UsageTabId>("overview");
  const [payload, setPayload] = useState<UsageObservabilityHubPayload | null>(
    null,
  );
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [resettingKey, setResettingKey] = useState<string | null>(null);
  const [openBreakers, setOpenBreakers] = useState<Record<string, boolean>>({});

  const applyPayload = useCallback((data: UsageObservabilityHubPayload) => {
    const observedAt = Date.now();
    const nextBreakers: Record<string, boolean> = {};
    for (const provider of data.browserProviders ?? []) {
      nextBreakers[provider.provider] = Boolean(
        provider.breakerUntil &&
        new Date(provider.breakerUntil).getTime() > observedAt,
      );
    }
    setOpenBreakers(nextBreakers);
    setPayload(data);
  }, []);

  const loadData = useCallback(
    async (selectedRange: UsageRange) => {
      setLoading(true);
      setError(null);
      try {
        const data = await fetchUsageOverview(selectedRange);
        applyPayload(data);
      } catch (err) {
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load usage telemetry.",
        );
      } finally {
        setLoading(false);
      }
    },
    [applyPayload],
  );

  useEffect(() => {
    const controller = new AbortController();
    void fetchUsageOverview(range, controller.signal)
      .then((data) => {
        if (controller.signal.aborted) return;
        applyPayload(data);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error
            ? err.message
            : "Unable to load usage telemetry.",
        );
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [range, applyPayload]);

  const handleResetBreaker = async (item: ModelRotationStateItem) => {
    const key = `${item.provider}:${item.model}`;
    setResettingKey(key);
    try {
      await apiMutateJson("/api/admin/usage/cooldowns/reset", {
        provider: item.provider,
        model: item.model,
        kind: "all",
      });
      await loadData(range);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed to reset breaker.");
    } finally {
      setResettingKey(null);
    }
  };

  const totals = payload?.overview.totals;
  const aiCallsCount = totals?.aiCallCount ?? totals?.callCount ?? 0;
  const infraCallsCount = totals?.infraCallCount ?? 0;
  const autoTurnsToday = payload?.overview.efficiency?.autoTurnsToday ?? 0;
  const displayErrorRate = payload
    ? (payload.errors.aiTotalCalls ?? 0) > 0
      ? (payload.errors.aiErrorRatePct ?? payload.errors.errorRatePct)
      : payload.errors.errorRatePct
    : null;
  const activeBreakersCount =
    payload?.modelQuotas.filter(
      (m) =>
        m.cooldownRemainingSeconds > 0 ||
        m.schemaBreakerActive ||
        m.wouldRotate,
    ).length ?? 0;

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="System Observability"
        title="Usage & Errors"
        description="Real-time AI token consumption, proactive TPM/RPD/TPD model rotation headroom, circuit breakers, error drilldowns, and third-party API quotas."
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <div
              role="group"
              aria-label="Time window"
              className="inline-flex rounded-md border border-line bg-surface p-0.5"
            >
              {RANGE_OPTIONS.map((opt) => (
                <button
                  key={opt.value}
                  type="button"
                  aria-pressed={range === opt.value}
                  onClick={() => {
                    if (opt.value === range) return;
                    setLoading(true);
                    setError(null);
                    setRange(opt.value);
                  }}
                  className={cn(
                    "cursor-pointer rounded-sm px-2.5 py-1 font-mono text-2xs transition-colors",
                    range === opt.value
                      ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                      : "text-mute hover:text-ink",
                  )}
                >
                  {opt.label}
                </button>
              ))}
            </div>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void loadData(range)}
              disabled={loading}
              className="gap-1.5 font-mono text-xs"
            >
              <RefreshCw
                className={cn("size-3.5", loading && "animate-spin")}
                aria-hidden="true"
              />
              Refresh
            </Button>
          </div>
        }
      />

      {error && (
        <Card className="border-crimson/40 bg-crimson/10 p-4 font-mono text-xs text-crimson">
          {error}
        </Card>
      )}

      {/* Top KPI strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Card className="border-line bg-surface p-4">
          <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
            <span>AI Tokens Used</span>
            <Cpu className="size-3.5 text-mute" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
            {totals ? formatCompactNumber(totals.aiTokens) : "—"}
          </p>
          <p className="mt-1 font-mono text-2xs text-mute tabular-nums">
            {totals
              ? `${formatCompactNumber(aiCallsCount)} AI calls${infraCallsCount > 0 ? ` · ${formatCompactNumber(infraCallsCount)} infra` : ""} · Auto saves ${autoTurnsToday > 0 ? `${payload?.overview.efficiency?.savingsPercent ?? 0}%` : "—"}`
              : error && !loading
                ? "Telemetry unavailable"
                : "Loading metrics"}
          </p>
        </Card>

        <Card className="border-line bg-surface p-4">
          <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
            <span>Error Rate</span>
            <AlertTriangle className="size-3.5 text-mute" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
            {displayErrorRate !== null ? `${displayErrorRate}%` : "—"}
          </p>
          <p className="mt-1 font-mono text-2xs text-mute tabular-nums">
            {payload
              ? (payload.errors.aiTotalCalls ?? 0) > 0
                ? `${payload.errors.aiTotalErrors ?? 0} failed / ${payload.errors.aiTotalCalls} AI calls${(payload.errors.infraTotalErrors ?? 0) > 0 ? ` · ${payload.errors.infraTotalErrors} infra` : ""}`
                : `${payload.errors.totalErrors} failed / ${payload.errors.totalCalls} infra calls (0 AI)`
              : error && !loading
                ? "Telemetry unavailable"
                : "Loading metrics"}
          </p>
        </Card>

        <Card className="border-line bg-surface p-4">
          <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
            <span>Rotating / Tripped Models</span>
            <Activity className="size-3.5 text-mute" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
            {payload ? activeBreakersCount : "—"}
          </p>
          <p className="mt-1 font-mono text-2xs text-mute">
            Proactive rotation engages at 85% cap
          </p>
        </Card>

        <Card className="border-line bg-surface p-4">
          <div className="flex items-center justify-between font-mono text-2xs tracking-wider text-mute uppercase">
            <span>3rd-Party Integrations</span>
            <Plug className="size-3.5 text-mute" aria-hidden="true" />
          </div>
          <p className="mt-2 font-display text-2xl font-bold text-ink tabular-nums">
            {payload
              ? `${payload.thirdPartyApis.filter((a) => a.status === "live").length}/${payload.thirdPartyApis.length}`
              : "—"}
          </p>
          <p className="mt-1 font-mono text-2xs text-mute">
            Murf, Google Workspace, B2, Inngest, Browser
          </p>
        </Card>
      </div>

      {/* Single-row accessible tabs */}
      <div className="border-b border-line">
        <div
          role="tablist"
          aria-label="Observability views"
          className="flex items-center gap-1 overflow-x-auto"
        >
          {TAB_ITEMS.map((tab, idx) => {
            const selected = activeTab === tab.id;
            return (
              <button
                key={tab.id}
                type="button"
                role="tab"
                id={`usage-tab-${tab.id}`}
                aria-selected={selected}
                aria-controls={`usage-panel-${tab.id}`}
                tabIndex={selected ? 0 : -1}
                onClick={() => setActiveTab(tab.id)}
                onKeyDown={(e) => {
                  let nextIdx: number | null = null;
                  if (e.key === "ArrowRight")
                    nextIdx = (idx + 1) % TAB_ITEMS.length;
                  else if (e.key === "ArrowLeft")
                    nextIdx = (idx - 1 + TAB_ITEMS.length) % TAB_ITEMS.length;
                  else if (e.key === "Home") nextIdx = 0;
                  else if (e.key === "End") nextIdx = TAB_ITEMS.length - 1;
                  if (nextIdx === null) return;
                  e.preventDefault();
                  const target = TAB_ITEMS[nextIdx]!;
                  setActiveTab(target.id);
                  document.getElementById(`usage-tab-${target.id}`)?.focus();
                }}
                className={cn(
                  "relative shrink-0 cursor-pointer px-3.5 py-2.5 font-mono text-xs transition-colors",
                  selected
                    ? "font-semibold text-ink after:absolute after:inset-x-0 after:bottom-0 after:h-[2px] after:bg-ink"
                    : "text-mute hover:text-ink",
                )}
              >
                {tab.label}
              </button>
            );
          })}
        </div>
      </div>

      {/* Overview Tab */}
      <div
        role="tabpanel"
        id="usage-panel-overview"
        aria-labelledby="usage-tab-overview"
        hidden={activeTab !== "overview"}
        className="space-y-4"
      >
        {(payload?.overview.modelBreakdown?.length ?? 0) > 0 && (
          <Card className="border-line bg-surface p-4">
            <h2
              id="usage-models-caption"
              className="mb-3 font-mono text-xs font-semibold tracking-wider text-ink uppercase"
            >
              AI Models Used in Window
            </h2>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="usage-models-caption"
              className="max-h-72 overflow-auto"
            >
              <table className="w-full border-collapse text-left font-mono text-xs">
                <thead className="sticky top-0 bg-cd-surface-2 text-3xs tracking-wider text-mute uppercase">
                  <tr>
                    <th className="px-3 py-2">Provider · Model</th>
                    <th className="px-3 py-2 text-right">Calls</th>
                    <th className="px-3 py-2 text-right">Errors</th>
                    <th className="px-3 py-2 text-right">Tokens</th>
                    <th className="px-3 py-2 text-right">Avg Latency</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {(payload?.overview.modelBreakdown ?? []).map((m) => (
                    <tr
                      key={`${m.provider}:${m.model}`}
                      className="hover:bg-cd-surface-2/60"
                    >
                      <td className="px-3 py-2 text-ink">
                        {m.provider} · {m.model}
                      </td>
                      <td className="px-3 py-2 text-right text-ink tabular-nums">
                        {formatCompactNumber(m.callCount)}
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2 text-right tabular-nums",
                          m.errorCount > 0 ? "text-crimson" : "text-mute",
                        )}
                      >
                        {m.errorCount}
                      </td>
                      <td className="px-3 py-2 text-right text-ink tabular-nums">
                        {m.totalTokens > 0
                          ? formatCompactNumber(m.totalTokens)
                          : "—"}
                      </td>
                      <td className="px-3 py-2 text-right text-mute tabular-nums">
                        {m.avgLatencyMs > 0 ? `${m.avgLatencyMs}ms` : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}

        <Card className="border-line bg-surface p-4">
          <h2
            id="usage-buckets-caption"
            className="mb-3 font-mono text-xs font-semibold tracking-wider text-ink uppercase"
          >
            Usage Buckets by Surface & Provider
          </h2>
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="usage-buckets-caption"
            className="max-h-[460px] overflow-auto"
          >
            <table className="w-full border-collapse text-left font-mono text-xs">
              <thead className="sticky top-0 bg-cd-surface-2 text-3xs tracking-wider text-mute uppercase">
                <tr>
                  <th className="px-3 py-2">Bucket</th>
                  <th className="px-3 py-2 text-right">Calls</th>
                  <th className="px-3 py-2 text-right">Errors</th>
                  <th className="px-3 py-2 text-right">Tokens</th>
                  <th className="px-3 py-2 text-right">Avg Latency</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(payload?.overview.buckets ?? [])
                  .filter((b) => b.callCount > 0)
                  .map((b) => (
                    <tr
                      key={`${b.key.surface}:${b.key.provider}:${b.key.operation}:${b.key.backend}`}
                      className="hover:bg-cd-surface-2/60"
                    >
                      <td className="px-3 py-2 text-ink">{b.label}</td>
                      <td className="px-3 py-2 text-right text-ink tabular-nums">
                        {formatCompactNumber(b.callCount)}
                      </td>
                      <td
                        className={cn(
                          "px-3 py-2 text-right tabular-nums",
                          b.errorCount > 0 ? "text-crimson" : "text-mute",
                        )}
                      >
                        {b.errorCount}
                      </td>
                      <td className="px-3 py-2 text-right text-mute tabular-nums">
                        {b.totalTokens > 0
                          ? formatCompactNumber(b.totalTokens)
                          : "—"}
                      </td>
                      <td className="px-3 py-2 text-right text-mute tabular-nums">
                        {b.avgLatencyMs > 0 ? `${b.avgLatencyMs}ms` : "—"}
                      </td>
                    </tr>
                  ))}
                {payload &&
                  payload.overview.buckets.every((b) => b.callCount === 0) && (
                    <tr>
                      <td
                        colSpan={5}
                        className="px-3 py-6 text-center text-mute"
                      >
                        No recorded API calls in this range yet.
                      </td>
                    </tr>
                  )}
              </tbody>
            </table>
          </div>
        </Card>
      </div>

      {/* AI Models & Rotation Tab */}
      <div
        role="tabpanel"
        id="usage-panel-models"
        aria-labelledby="usage-tab-models"
        hidden={activeTab !== "models"}
        className="space-y-4"
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {(payload?.modelQuotas ?? []).map((item) => {
            const key = `${item.provider}:${item.model}`;
            const hasActiveBreaker =
              item.cooldownRemainingSeconds > 0 || item.schemaBreakerActive;
            return (
              <Card key={key} className="space-y-3 border-line bg-surface p-4">
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-ink">
                      {item.label}
                    </p>
                    <p className="font-mono text-3xs text-mute">
                      {item.provider} · {item.model} ·{" "}
                      {item.writeSafe ? "WRITE_SAFE" : "read-only"}
                    </p>
                  </div>
                  <div className="flex items-center gap-1.5">
                    {item.schemaBreakerActive ? (
                      <StatusPill state="degraded" label="schema breaker" />
                    ) : item.cooldownRemainingSeconds > 0 ? (
                      <StatusPill
                        state="degraded"
                        label={`429 · ${item.cooldownRemainingSeconds}s`}
                      />
                    ) : item.wouldRotate ? (
                      <StatusPill
                        state="warning"
                        label={`rotating (${item.blockReason})`}
                      />
                    ) : (
                      <StatusPill state="ok" label="healthy" />
                    )}
                  </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                  <QuotaProgressBar
                    pct={item.utilization.tpmPct}
                    label={`TPM: ${formatCompactNumber(item.used.tpm)}${item.limits.tpmLimit ? ` / ${formatCompactNumber(item.limits.tpmLimit)}` : ""}`}
                  />
                  <QuotaProgressBar
                    pct={item.utilization.rpdPct}
                    label={`RPD: ${formatCompactNumber(item.used.rpd)}${item.limits.rpdLimit ? ` / ${formatCompactNumber(item.limits.rpdLimit)}` : ""}`}
                  />
                  <QuotaProgressBar
                    pct={item.utilization.rpmPct}
                    label={`RPM: ${item.used.rpm}${item.limits.rpmLimit ? ` / ${item.limits.rpmLimit}` : ""}`}
                  />
                  <QuotaProgressBar
                    pct={item.utilization.tpdPct}
                    label={`TPD: ${formatCompactNumber(item.used.tpd)}${item.limits.tpdLimit ? ` / ${formatCompactNumber(item.limits.tpdLimit)}` : ""}`}
                  />
                </div>

                {hasActiveBreaker && (
                  <div className="flex justify-end pt-1">
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={resettingKey === key}
                      onClick={() => void handleResetBreaker(item)}
                      className="h-7 gap-1.5 font-mono text-2xs"
                    >
                      <RotateCcw className="size-3" aria-hidden="true" />
                      {resettingKey === key ? "Resetting..." : "Reset Breaker"}
                    </Button>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </div>

      {/* Errors & Breakers Tab */}
      <div
        role="tabpanel"
        aria-labelledby="usage-tab-errors"
        hidden={activeTab !== "errors"}
        className="space-y-4"
      >
        <Card className="border-line bg-surface p-4">
          <h2
            id="errors-breakdown-caption"
            className="mb-3 font-mono text-xs font-semibold tracking-wider text-ink uppercase"
          >
            Grouped Failures by Provider & ErrorKind
          </h2>
          <div
            tabIndex={0}
            role="region"
            aria-labelledby="errors-breakdown-caption"
            className="overflow-auto"
          >
            <table className="w-full border-collapse text-left font-mono text-xs">
              <thead className="bg-cd-surface-2 text-3xs tracking-wider text-mute uppercase">
                <tr>
                  <th className="px-3 py-2">Provider</th>
                  <th className="px-3 py-2">Kind</th>
                  <th className="px-3 py-2 text-right">Count</th>
                  <th className="px-3 py-2">Sample Message</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line">
                {(payload?.errors.byProviderAndKind ?? []).map((errBucket) => (
                  <tr key={`${errBucket.provider}:${errBucket.errorKind}`}>
                    <td className="px-3 py-2 text-ink">{errBucket.provider}</td>
                    <td className="px-3 py-2">
                      <StatusPill
                        state="degraded"
                        label={errBucket.errorKind}
                      />
                    </td>
                    <td className="px-3 py-2 text-right text-crimson tabular-nums">
                      {errBucket.count}
                    </td>
                    <td className="max-w-md truncate px-3 py-2 text-mute">
                      {errBucket.sampleMessage ?? "—"}
                    </td>
                  </tr>
                ))}
                {payload && payload.errors.byProviderAndKind.length === 0 && (
                  <tr>
                    <td colSpan={4} className="px-3 py-6 text-center text-mute">
                      <span className="inline-flex items-center gap-1.5">
                        <ShieldCheck
                          className="size-3.5 text-emerald"
                          aria-hidden="true"
                        />
                        Zero provider errors recorded in this window.
                      </span>
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </Card>

        {(payload?.recentErrors?.length ?? 0) > 0 && (
          <Card className="border-line bg-surface p-4">
            <h2
              id="recent-errors-caption"
              className="mb-3 font-mono text-xs font-semibold tracking-wider text-ink uppercase"
            >
              Recent Failing Calls
            </h2>
            <div
              tabIndex={0}
              role="region"
              aria-labelledby="recent-errors-caption"
              className="max-h-[360px] overflow-auto"
            >
              <table className="w-full border-collapse text-left font-mono text-xs">
                <thead className="sticky top-0 bg-cd-surface-2 text-3xs tracking-wider text-mute uppercase">
                  <tr>
                    <th className="px-3 py-2">Time</th>
                    <th className="px-3 py-2">Provider / Model</th>
                    <th className="px-3 py-2">Status / Kind</th>
                    <th className="px-3 py-2">Detail</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {(payload?.recentErrors ?? []).map((evt) => (
                    <tr key={evt.id}>
                      <td className="px-3 py-2 whitespace-nowrap text-mute">
                        {new Date(evt.createdAt).toLocaleString("en-IN", {
                          timeZone: "Asia/Kolkata",
                          month: "short",
                          day: "numeric",
                          hour: "2-digit",
                          minute: "2-digit",
                        })}
                      </td>
                      <td className="px-3 py-2 text-ink">
                        {evt.provider} · {evt.model}
                      </td>
                      <td className="px-3 py-2 text-crimson">
                        {evt.statusCode} · {evt.errorKind ?? "error"}
                      </td>
                      <td className="max-w-md truncate px-3 py-2 text-mute">
                        {evt.errorMessage ?? "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </Card>
        )}
      </div>

      {/* 3rd-Party APIs Tab */}
      <div
        role="tabpanel"
        aria-labelledby="usage-tab-apis"
        hidden={activeTab !== "apis"}
        className="space-y-4"
      >
        <div className="grid grid-cols-1 gap-3 md:grid-cols-2 lg:grid-cols-3">
          {(payload?.thirdPartyApis ?? []).map(
            (api: ThirdPartyApiTelemetryItem) => (
              <Card
                key={api.id}
                className="space-y-2 border-line bg-surface p-4"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <p className="font-mono text-xs font-semibold text-ink">
                      {api.name}
                    </p>
                    <p className="font-mono text-3xs tracking-wider text-mute uppercase">
                      {api.category}
                    </p>
                  </div>
                  <StatusPill state={api.status} label={api.status} />
                </div>

                <div className="flex items-center justify-between border-t border-line pt-2 font-mono text-2xs tabular-nums">
                  <span className="text-mute">
                    Calls: <strong className="text-ink">{api.calls}</strong>
                  </span>
                  <span
                    className={api.errors > 0 ? "text-crimson" : "text-mute"}
                  >
                    Errors: <strong>{api.errors}</strong>
                  </span>
                  <span className="text-mute">
                    {api.avgLatencyMs > 0 ? `${api.avgLatencyMs}ms` : "—"}
                  </span>
                </div>

                {api.quotaLimit !== null && api.quotaUsed !== null && (
                  <QuotaProgressBar
                    pct={Math.round((api.quotaUsed / api.quotaLimit) * 100)}
                    label={`${formatCompactNumber(api.quotaUsed)} / ${formatCompactNumber(api.quotaLimit)} ${api.quotaUnit ?? ""}`}
                  />
                )}

                <p className="truncate font-mono text-3xs text-mute">
                  {api.detail}
                </p>
              </Card>
            ),
          )}
        </div>

        {(payload?.browserProviders?.length ?? 0) > 0 && (
          <Card className="space-y-3 border-line bg-surface p-4">
            <h2 className="font-mono text-xs font-semibold tracking-wider text-ink uppercase">
              Browser Providers, Cost &amp; Breakers
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-4">
              {(payload?.browserProviders ?? []).map((bp) => {
                const breakerOpen = openBreakers[bp.provider] === true;
                return (
                  <div
                    key={bp.provider}
                    className="space-y-2 rounded-lg border border-line bg-bg p-3 font-mono text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-ink">{bp.label}</span>
                      <StatusPill
                        state={
                          breakerOpen
                            ? "degraded"
                            : bp.configured
                              ? "live"
                              : "unconfigured"
                        }
                        label={
                          breakerOpen
                            ? "breaker"
                            : bp.configured
                              ? "ready"
                              : "missing"
                        }
                      />
                    </div>
                    <QuotaProgressBar
                      pct={bp.budgetUsedPct}
                      label={`Budget: $${(bp.spentMicros / 1_000_000).toFixed(2)} / $${(bp.monthlyBudgetMicros / 1_000_000).toFixed(2)}`}
                    />
                    <p className="text-3xs text-mute">
                      Latency:{" "}
                      {bp.lastLatencyMs ? `${bp.lastLatencyMs}ms` : "—"}
                    </p>
                  </div>
                );
              })}
            </div>
          </Card>
        )}
      </div>
    </div>
  );
}
