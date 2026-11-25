/**
 * @file api-usage-plate.tsx
 * @description API service health and usage telemetry plate for the executive Overview.
 */

import Link from "next/link";
import type {
  UsageOverviewResult,
  UsageRange,
} from "@/server/jarvis/usage-repository";
import type {
  ServiceHealthRow,
  ServiceHealthSnapshot,
  ServiceHealthState,
} from "@/server/jarvis/service-health";

interface ApiUsagePlateProps {
  health: ServiceHealthSnapshot;
  usage: UsageOverviewResult;
  activeRange: UsageRange;
}

const RANGE_OPTIONS: UsageRange[] = ["today", "7d", "all"];

function healthStateLabel(state: ServiceHealthState): string {
  switch (state) {
    case "live":
      return "Live";
    case "down":
      return "Down";
    case "unconfigured":
      return "Unconfigured";
    case "webhook_off":
      return "Webhook off";
    case "local_only":
      return "Local only";
    case "memory_fallback":
      return "Memory fallback";
    case "keyless":
      return "Keyless";
    default:
      return state;
  }
}

function healthStateClass(state: ServiceHealthState): string {
  switch (state) {
    case "live":
    case "keyless":
      return "text-arc";
    case "down":
    case "webhook_off":
      return "text-red";
    case "local_only":
    case "memory_fallback":
    case "unconfigured":
    default:
      return "text-mute";
  }
}

function ServiceStatusCard({ row }: { row: ServiceHealthRow }) {
  return (
    <div className="rounded border border-line/40 bg-surface/40 p-3 space-y-1">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] font-mono font-bold uppercase tracking-wider text-ink">
          {row.name}
        </span>
        <span
          className={`text-[10px] font-mono font-bold uppercase ${healthStateClass(row.state)}`}
        >
          {healthStateLabel(row.state)}
        </span>
      </div>
      <p className="text-[10px] font-mono text-mute leading-relaxed">
        {row.detail}
      </p>
    </div>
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

export function ApiUsagePlate({
  health,
  usage,
  activeRange,
}: ApiUsagePlateProps) {
  const displayBuckets = usage.buckets;

  return (
    <section className="rounded-lg border border-line bg-surface/70 p-5 sm:p-6 space-y-6">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-line/60 pb-3">
        <div>
          <h2 className="font-display text-base font-bold uppercase tracking-wider text-ink">
            API Services & Usage
          </h2>
          <p className="text-[11px] font-mono text-mute">
            Live probes (cached 60s) · token and request telemetry from
            LlmUsageLog
          </p>
          <p className="text-[10px] font-mono text-mute mt-0.5">
            Checked {formatIstShort(health.checkedAt)} IST
          </p>
        </div>
        <div className="flex flex-wrap gap-1.5">
          {RANGE_OPTIONS.map((range) => (
            <Link
              key={range}
              href={range === "7d" ? "/admin" : `/admin?usage=${range}`}
              className={`text-[10px] font-mono uppercase px-2.5 py-1 rounded border transition-colors focus-visible:outline-2 focus-visible:outline-gold ${
                activeRange === range
                  ? "border-gold text-gold bg-gold/10"
                  : "border-line text-mute hover:text-ink hover:bg-surface/50"
              }`}
            >
              {range === "7d" ? "7 days" : range}
            </Link>
          ))}
        </div>
      </div>

      <div>
        <h3 className="text-[10px] font-mono font-bold uppercase tracking-widest text-mute mb-3">
          Service status
        </h3>
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5">
          {health.services.map((row) => (
            <ServiceStatusCard key={row.id} row={row} />
          ))}
        </div>
      </div>

      <div className="grid grid-cols-3 gap-3 border-y border-line/40 py-4">
        <div>
          <span className="text-[10px] font-mono text-mute uppercase">
            AI tokens
          </span>
          <p className="font-display text-2xl font-black text-ink">
            {usage.totals.aiTokens.toLocaleString()}
          </p>
        </div>
        <div>
          <span className="text-[10px] font-mono text-mute uppercase">
            API calls
          </span>
          <p className="font-display text-2xl font-black text-ink">
            {usage.totals.callCount.toLocaleString()}
          </p>
        </div>
        <div>
          <span className="text-[10px] font-mono text-mute uppercase">
            Errors
          </span>
          <p className="font-display text-2xl font-black text-red">
            {usage.totals.errorCount.toLocaleString()}
          </p>
        </div>
      </div>

      <div>
        <h3 className="text-[10px] font-mono font-bold uppercase tracking-widest text-mute mb-3">
          Usage by surface
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-[11px] font-mono">
            <thead>
              <tr className="text-mute border-b border-line/40">
                <th className="py-2 pr-3 font-normal">Surface</th>
                <th className="py-2 pr-3 font-normal text-right">Calls</th>
                <th className="py-2 pr-3 font-normal text-right">Errors</th>
                <th className="py-2 pr-3 font-normal text-right">Tokens</th>
                <th className="py-2 font-normal text-right">Avg ms</th>
              </tr>
            </thead>
            <tbody>
              {displayBuckets.map((bucket) => (
                <tr
                  key={`${bucket.label}-${bucket.key.backend}`}
                  className="border-b border-line/20 text-ink"
                >
                  <td className="py-2 pr-3 text-ink">{bucket.label}</td>
                  <td className="py-2 pr-3 text-right">{bucket.callCount}</td>
                  <td
                    className={`py-2 pr-3 text-right ${
                      bucket.errorCount > 0 ? "text-red" : "text-mute"
                    }`}
                  >
                    {bucket.errorCount}
                  </td>
                  <td className="py-2 pr-3 text-right text-mute">
                    {bucket.totalTokens.toLocaleString()}
                  </td>
                  <td className="py-2 text-right text-mute">
                    {bucket.avgLatencyMs}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      {usage.recent.length > 0 && (
        <div>
          <h3 className="text-[10px] font-mono font-bold uppercase tracking-widest text-mute mb-3">
            Recent calls
          </h3>
          <ul className="space-y-1.5 max-h-64 overflow-y-auto">
            {usage.recent.map((event) => (
              <li
                key={event.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-[10px] font-mono border border-line/30 rounded px-2.5 py-1.5 bg-surface/30"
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
                      ? "text-gold"
                      : "text-red"
                  }
                >
                  {event.statusCode || "—"}
                </span>
                {event.totalTokens > 0 && (
                  <span className="text-mute">{event.totalTokens} tok</span>
                )}
                {event.errorMessage && (
                  <span className="text-mute truncate max-w-50">
                    {event.errorMessage}
                  </span>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
