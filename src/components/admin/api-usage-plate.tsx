/**
 * @file api-usage-plate.tsx
 * @description Wide Activity chart and right-rail health/latency tiles for Overview (/admin).
 *              Renders UsageBucketStats inline SVG bars, median reply latency, and degraded/down
 *              service alerts using CSS design tokens with zero external chart libraries.
 *
 * @responsibilities
 * - Render wide inline SVG Activity bar chart across UsageBucketStats.
 * - Display Reply Time (median latency) tile computed from usage events.
 * - Highlight degraded or down services from ServiceHealthSnapshot.
 * - Provide compact per-surface telemetry table and recent event log.
 *
 * @dependencies
 * - src/components/admin/metric-sparkline.tsx
 * - src/server/jarvis/usage-aggregate.ts
 * - src/server/jarvis/service-health.ts
 *
 * @usedBy
 * - src/app/admin/(dashboard)/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import Link from "next/link";
import { AlertTriangle, CheckCircle2, Clock } from "lucide-react";
import { MetricSparkline } from "@/components/admin/metric-sparkline";
import {
  computeMedianLatencyMs,
  type UsageOverviewResult,
  type UsageRange,
} from "@/server/jarvis/usage-aggregate";
import type {
  ServiceHealthRow,
  ServiceHealthSnapshot,
  ServiceHealthState,
} from "@/server/jarvis/service-health";
import type { BrowserUsageSummary } from "@/server/jarvis/browser/usage";

interface ApiUsagePlateProps {
  health: ServiceHealthSnapshot;
  usage: UsageOverviewResult;
  activeRange: UsageRange;
  browser?: BrowserUsageSummary | null;
}

function healthStateLabel(state: ServiceHealthState): string {
  switch (state) {
    case "live":
      return "Live";
    case "down":
      return "Down";
    case "unconfigured":
      return "Unset";
    case "webhook_off":
      return "Webhook off";
    case "local_only":
      return "Local only";
    case "memory_fallback":
      return "Memory";
    case "keyless":
      return "Keyless";
    default:
      return state;
  }
}

function isIssueState(state: ServiceHealthState): boolean {
  return (
    state === "down" ||
    state === "webhook_off" ||
    state === "local_only" ||
    state === "memory_fallback"
  );
}

function formatIstShort(date: Date): string {
  return new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).format(date);
}

function shortBucketLabel(label: string): string {
  return label
    .replace(" · chat", "")
    .replace(" · embeddings", " emb")
    .replace(" · Whisper", " STT")
    .replace(" · TTS", "")
    .replace(" · search", " srch")
    .replace(" · scrape", " scrp")
    .replace(" · message", " msg")
    .replace(" · voice", " vox")
    .replace(" · cron tick", " cron")
    .replace(" · cooldown check", " chk")
    .replace(" · cooldown set", " set")
    .replace(" · check (memory)", " m-chk")
    .replace(" · set (memory)", " m-set");
}

export function ApiUsagePlate({
  health,
  usage,
  activeRange,
  browser,
}: ApiUsagePlateProps) {
  const buckets = usage.buckets;
  const maxCalls = Math.max(1, ...buckets.map((b) => b.callCount));
  const medianLatencyMs = computeMedianLatencyMs(usage.recent);
  const recentLatencies = [...usage.recent]
    .reverse()
    .map((e) => e.latencyMs)
    .slice(-14);

  const issueServices = health.services.filter((s) => isIssueState(s.state));
  const downCount = health.services.filter(
    (s) => s.state === "down" || s.state === "webhook_off",
  ).length;
  const liveCount = health.services.filter(
    (s) => s.state === "live" || s.state === "keyless",
  ).length;

  const chartWidth = 680;
  const chartHeight = 168;
  const padLeft = 10;
  const padBottom = 34;
  const plotHeight = chartHeight - padBottom - 12;
  const colStep = (chartWidth - padLeft * 2) / Math.max(1, buckets.length);
  const barWidth = Math.max(10, Math.min(26, colStep * 0.56));

  return (
    <div className="grid grid-cols-1 items-stretch gap-4 lg:grid-cols-12">
      {/* Main Wide Activity Card (8 cols) */}
      <section className="space-y-5 rounded-xl border border-line bg-surface/80 p-5 lg:col-span-8">
        <div className="flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-display text-lg font-bold tracking-wider text-ink uppercase">
              Activity
            </h2>
            <p className="font-mono text-xs text-mute">
              {activeRange === "today"
                ? "Today (IST)"
                : activeRange === "all"
                  ? "All recorded usage"
                  : "Last 7 days"}{" "}
              · Checked {formatIstShort(health.checkedAt)} IST
            </p>
          </div>

          <div className="flex items-center gap-5 text-right">
            <div>
              <span className="block font-mono text-3xs text-mute uppercase">
                Tokens
              </span>
              <span className="font-display text-xl font-black text-ink">
                {usage.totals.aiTokens.toLocaleString()}
              </span>
            </div>
            <div>
              <span className="block font-mono text-3xs text-mute uppercase">
                Calls
              </span>
              <span className="font-display text-xl font-black text-arc">
                {usage.totals.callCount.toLocaleString()}
              </span>
            </div>
            <div>
              <span className="block font-mono text-3xs text-mute uppercase">
                Errors
              </span>
              <span
                className={`font-display text-xl font-black ${
                  usage.totals.errorCount > 0 ? "text-red" : "text-mute"
                }`}
              >
                {usage.totals.errorCount.toLocaleString()}
              </span>
            </div>
          </div>
        </div>

        {/* Wide Inline SVG Activity Bar Chart */}
        <div className="overflow-x-auto rounded-lg border border-line/60 bg-bg/50 p-3">
          <svg
            viewBox={`0 0 ${chartWidth} ${chartHeight}`}
            className="block h-auto w-full min-w-sheet"
            role="img"
            aria-label="API calls and errors activity by service bucket"
          >
            {[0.25, 0.5, 0.75, 1].map((frac) => {
              const y = 12 + plotHeight * (1 - frac);
              return (
                <line
                  key={frac}
                  x1={padLeft}
                  y1={y}
                  x2={chartWidth - padLeft}
                  y2={y}
                  stroke="var(--color-line)"
                  strokeOpacity={0.5}
                  strokeDasharray="3 4"
                />
              );
            })}

            {buckets.map((bucket, idx) => {
              const cx = padLeft + colStep * idx + colStep / 2;
              const barH = Math.max(
                bucket.callCount > 0 ? 4 : 2,
                (bucket.callCount / maxCalls) * plotHeight,
              );
              const errH =
                bucket.errorCount > 0
                  ? Math.max(3, (bucket.errorCount / maxCalls) * plotHeight)
                  : 0;
              const y = 12 + plotHeight - barH;
              const errY = 12 + plotHeight - errH;

              return (
                <g key={`${bucket.label}-${bucket.key.backend}`}>
                  <rect
                    x={cx - barWidth / 2}
                    y={y}
                    width={barWidth}
                    height={barH}
                    rx={3}
                    fill={
                      bucket.callCount > 0
                        ? "var(--color-arc)"
                        : "var(--color-line)"
                    }
                    fillOpacity={bucket.callCount > 0 ? 0.78 : 0.35}
                  >
                    <title>
                      {bucket.label}: {bucket.callCount} calls,{" "}
                      {bucket.errorCount} errors, {bucket.avgLatencyMs}ms avg
                    </title>
                  </rect>
                  {errH > 0 && (
                    <rect
                      x={cx - barWidth / 2}
                      y={errY}
                      width={barWidth}
                      height={errH}
                      rx={2}
                      fill="var(--color-red)"
                      fillOpacity={0.9}
                    />
                  )}
                  <text
                    x={cx}
                    y={chartHeight - 16}
                    textAnchor="middle"
                    fill="var(--color-mute)"
                    fontSize="8"
                    className="font-mono"
                  >
                    {shortBucketLabel(bucket.label).slice(0, 8)}
                  </text>
                  <text
                    x={cx}
                    y={chartHeight - 5}
                    textAnchor="middle"
                    fill="var(--color-ink-soft)"
                    fontSize="8.5"
                    fontWeight="700"
                    className="font-mono"
                  >
                    {bucket.callCount}
                  </text>
                </g>
              );
            })}
          </svg>
        </div>

        {/* Compact Expandable Surface Breakdown */}
        <details className="group rounded-lg border border-line/60 bg-bg/40 px-3.5 py-2">
          <summary className="flex cursor-pointer items-center justify-between font-mono text-2xs text-ink-soft hover:text-ink">
            <span>
              Surface breakdown &amp; recent calls ({usage.recent.length})
            </span>
            <span className="text-3xs text-mute group-open:hidden">Expand</span>
          </summary>
          <div className="space-y-4 pt-3">
            <div className="overflow-x-auto">
              <table className="w-full text-left font-mono text-2xs">
                <thead>
                  <tr className="border-b border-line/40 text-mute">
                    <th scope="col" className="py-1.5 pr-3 font-normal">
                      Surface
                    </th>
                    <th
                      scope="col"
                      className="py-1.5 pr-3 text-right font-normal"
                    >
                      Calls
                    </th>
                    <th
                      scope="col"
                      className="py-1.5 pr-3 text-right font-normal"
                    >
                      Errors
                    </th>
                    <th
                      scope="col"
                      className="py-1.5 pr-3 text-right font-normal"
                    >
                      Tokens
                    </th>
                    <th scope="col" className="py-1.5 text-right font-normal">
                      Avg ms
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {buckets.map((bucket) => (
                    <tr
                      key={`${bucket.label}-${bucket.key.backend}-tbl`}
                      className="border-b border-line/20 text-ink"
                    >
                      <td className="py-1.5 pr-3">{bucket.label}</td>
                      <td className="py-1.5 pr-3 text-right">
                        {bucket.callCount}
                      </td>
                      <td
                        className={`py-1.5 pr-3 text-right ${
                          bucket.errorCount > 0 ? "text-red" : "text-mute"
                        }`}
                      >
                        {bucket.errorCount}
                      </td>
                      <td className="py-1.5 pr-3 text-right text-mute">
                        {bucket.totalTokens.toLocaleString()}
                      </td>
                      <td className="py-1.5 text-right text-mute">
                        {bucket.avgLatencyMs}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>

            {usage.recent.length > 0 && (
              <ul className="max-h-48 space-y-1 overflow-y-auto">
                {usage.recent.slice(0, 12).map((event) => (
                  <li
                    key={event.id}
                    className="flex flex-wrap items-center gap-x-2.5 gap-y-0.5 rounded-sm border border-line/30 bg-surface/30 px-2 py-1 font-mono text-3xs"
                  >
                    <span className="text-mute">
                      {formatIstShort(event.createdAt)}
                    </span>
                    <span className="text-arc">{event.surface}</span>
                    <span className="text-ink">
                      {event.provider}/{event.operation}
                    </span>
                    <span className="text-mute">{event.latencyMs}ms</span>
                    <span
                      className={
                        event.statusCode >= 200 && event.statusCode <= 299
                          ? "text-ink"
                          : "text-red"
                      }
                    >
                      {event.statusCode || "—"}
                    </span>
                  </li>
                ))}
              </ul>
            )}
          </div>
        </details>
      </section>

      {/* Right Rail: Median Reply Time + Degraded/Down Services (4 cols) */}
      <div className="flex flex-col gap-4 lg:col-span-4">
        {/* Daily Provider Requests + Murf Quota + Auto Efficiency */}
        {(usage.dailyProviderCounts || usage.efficiency || usage.murfQuota) && (
          <article
            data-testid="overview-efficiency-card"
            className="space-y-4 rounded-xl border border-line bg-surface/80 p-5"
          >
            {usage.efficiency && (
              <div className="space-y-2 border-b border-line/60 pb-3">
                <div className="flex items-center justify-between gap-2">
                  <span className="font-mono text-2xs tracking-wider text-mute uppercase">
                    Auto Efficiency (Today)
                  </span>
                  <span className="font-mono text-3xs font-bold text-emerald">
                    {usage.efficiency.autoTurnsToday} auto turns
                  </span>
                </div>
                <div className="grid grid-cols-3 gap-2 font-mono text-xs">
                  <div className="rounded-lg border border-line/60 bg-bg/50 px-2.5 py-2">
                    <span className="block text-3xs text-mute">Actual</span>
                    <strong className="text-sm text-ink tabular-nums">
                      {usage.efficiency.actualTokens.toLocaleString()}
                    </strong>
                  </div>
                  <div className="rounded-lg border border-line/60 bg-bg/50 px-2.5 py-2">
                    <span className="block text-3xs text-mute">Baseline</span>
                    <strong className="text-sm text-ink-soft tabular-nums">
                      {usage.efficiency.baselineTokens.toLocaleString()}
                    </strong>
                  </div>
                  <div className="rounded-lg border border-emerald/40 bg-emerald/10 px-2.5 py-2">
                    <span className="block text-3xs text-emerald">Saved</span>
                    <strong className="text-sm text-emerald tabular-nums">
                      {usage.efficiency.savingsTokens.toLocaleString()}
                      {usage.efficiency.baselineTokens > 0
                        ? ` (${usage.efficiency.savingsPercent}%)`
                        : ""}
                    </strong>
                  </div>
                </div>
              </div>
            )}

            {usage.dailyProviderCounts && (
              <div data-testid="overview-daily-counts" className="space-y-2">
                <span className="block font-mono text-2xs tracking-wider text-mute uppercase">
                  Daily Provider Requests (IST)
                </span>
                <div className="grid grid-cols-2 gap-1.5 font-mono text-2xs sm:grid-cols-3 lg:grid-cols-2">
                  {usage.dailyProviderCounts.map((item) => (
                    <div
                      key={item.provider}
                      className="flex items-center justify-between gap-1.5 rounded-lg border border-line/60 bg-bg/50 px-2.5 py-1.5"
                    >
                      <span className="truncate text-ink-soft">
                        {item.label}
                      </span>
                      <span
                        className={`font-bold tabular-nums ${
                          item.coolingDown ? "text-red" : "text-ink"
                        }`}
                      >
                        {item.requestsToday}
                        {item.softDailyCap !== null ? (
                          <span className="text-3xs font-normal text-mute">
                            /{item.softDailyCap}
                          </span>
                        ) : null}
                      </span>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {usage.murfQuota && (
              <div className="space-y-1.5 border-t border-line/60 pt-1">
                <div className="flex items-center justify-between gap-2 font-mono text-2xs">
                  <span className="text-mute">Murf monthly chars</span>
                  <span
                    className={`font-bold tabular-nums ${
                      usage.murfQuota.warningLevel === "critical"
                        ? "text-red"
                        : usage.murfQuota.warningLevel === "amber"
                          ? "text-ink"
                          : "text-arc"
                    }`}
                  >
                    {usage.murfQuota.usedChars.toLocaleString()} /{" "}
                    {usage.murfQuota.monthlyCap.toLocaleString()} (
                    {usage.murfQuota.percentUsed}%)
                  </span>
                </div>
                <progress
                  className="jarvis-progress h-1.5 w-full"
                  value={usage.murfQuota.percentUsed}
                  max={100}
                />
              </div>
            )}
          </article>
        )}

        {/* Median Latency / Reply Time Tile */}
        <article className="space-y-3 rounded-xl border border-line bg-surface/80 p-5">
          <div className="flex items-center justify-between">
            <span className="font-mono text-2xs tracking-wider text-mute uppercase">
              Median Latency
            </span>
            <Clock className="size-3.5 text-ink" aria-hidden="true" />
          </div>
          <div className="flex items-baseline justify-between gap-2">
            <p className="font-display text-3xl font-black text-ink">
              {medianLatencyMs !== null ? `${medianLatencyMs} ms` : "—"}
            </p>
            <span className="font-mono text-2xs text-mute">
              {usage.recent.length} recent samples
            </span>
          </div>
          <MetricSparkline
            values={
              recentLatencies.length >= 2
                ? recentLatencies
                : [medianLatencyMs ?? 0, medianLatencyMs ?? 0]
            }
            className="text-ink"
            height={30}
          />
          <p className="font-mono text-2xs text-mute">
            Median response latency across active API surfaces
          </p>
        </article>

        {/* Degraded / Down Services Rail */}
        <article className="flex-1 space-y-3 rounded-xl border border-line bg-surface/80 p-5">
          <div className="flex items-center justify-between border-b border-line/60 pb-2.5">
            <div>
              <h3 className="font-display text-sm font-bold tracking-wider text-ink uppercase">
                Service Alerts
              </h3>
              <p className="font-mono text-3xs text-mute">
                {liveCount}/{health.services.length} healthy · {downCount} down
              </p>
            </div>
            <Link
              href="/admin/settings"
              className="rounded-sm font-mono text-2xs text-ink hover:underline focus-visible:outline-2 focus-visible:outline-ink"
            >
              Keys →
            </Link>
          </div>

          {issueServices.length === 0 ? (
            <div className="flex items-center gap-2 rounded-lg border border-arc/30 bg-arc/5 p-3 font-mono text-xs text-arc">
              <CheckCircle2 className="size-4 shrink-0" aria-hidden="true" />
              <span>No degraded or down services detected.</span>
            </div>
          ) : (
            <ul className="space-y-2">
              {issueServices.map((row: ServiceHealthRow) => {
                const severe =
                  row.state === "down" || row.state === "webhook_off";
                return (
                  <li
                    key={row.id}
                    className={`space-y-0.5 rounded-lg border p-2.5 ${
                      severe
                        ? "border-red/40 bg-red/10"
                        : "border-line-strong bg-ink/10"
                    }`}
                  >
                    <div className="flex items-center justify-between gap-2 font-mono text-xs">
                      <span className="flex items-center gap-1.5 font-bold text-ink">
                        <AlertTriangle
                          className={`size-3 shrink-0 ${
                            severe ? "text-red" : "text-ink"
                          }`}
                          aria-hidden="true"
                        />
                        {row.name}
                      </span>
                      <span
                        className={`text-3xs font-bold uppercase ${
                          severe ? "text-red" : "text-ink"
                        }`}
                      >
                        {healthStateLabel(row.state)}
                      </span>
                    </div>
                    <p className="font-mono text-3xs/snug text-mute">
                      {row.detail}
                    </p>
                  </li>
                );
              })}
            </ul>
          )}

          {/* Quiet live chips */}
          <div className="flex flex-wrap gap-1.5 pt-1">
            {health.services
              .filter((s) => !isIssueState(s.state))
              .map((s) => (
                <span
                  key={s.id}
                  className="rounded-full border border-line/70 bg-bg/60 px-2 py-0.5 font-mono text-3xs text-ink-soft"
                >
                  {s.name} · {healthStateLabel(s.state)}
                </span>
              ))}
          </div>
        </article>
      </div>
      {browser ? (
        <section className="rounded-xl border border-line bg-bg/40 p-4">
          <h3 className="font-display text-sm font-bold tracking-wider text-ink uppercase">
            Browser · {browser.month}
          </h3>
          <p className="mt-1 font-mono text-xs text-mute">
            {browser.sessions} sessions · {browser.submitted} submitted ·{" "}
            {browser.units} units
            {browser.successRate === null
              ? ""
              : ` · ${Math.round(browser.successRate * 100)}% success`}
          </p>
        </section>
      ) : null}
    </div>
  );
}
