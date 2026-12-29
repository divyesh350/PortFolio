"use client";

import type { AdaptiveData } from "@/lib/jarvis/adaptive-data";
import { CheckCircle2, Circle, ArrowRight, MapPin } from "lucide-react";
import { StatusPill } from "./status-pill";

export function AdaptiveDataView({
  data,
  kind = "bar",
  unit = "",
  attribution,
}: {
  data: AdaptiveData;
  kind?: "bar" | "line";
  unit?: string;
  attribution?: string;
}) {
  switch (data.type) {
    case "table":
      if (!data.rows.length) return <EmptyData />;
      return (
        <div
          className="overflow-x-auto rounded-xl border border-cd-line"
          tabIndex={0}
          aria-label="Scrollable data table"
        >
          <table className="w-full text-left text-sm">
            <thead className="bg-cd-surface-2">
              <tr>
                {data.columns.map((column, i) => (
                  <th key={i} scope="col" className="px-3 py-2 font-medium">
                    {column}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-cd-line">
              {data.rows.map((row, i) => (
                <tr key={i}>
                  {row.map((cell, j) => (
                    <td key={j} className="px-3 py-2 tabular-nums">
                      {cell ?? "—"}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      );
    case "metric_summary":
      if (!data.items.length) return <EmptyData />;
      return (
        <dl className="grid grid-cols-1 gap-2 sm:grid-cols-2 xl:grid-cols-3">
          {data.items.map((item, i) => (
            <div key={i} className="jv-d1 rounded-xl p-3">
              <dt className="text-xs text-cd-muted">{item.label}</dt>
              <dd className="mt-1 text-xl font-semibold tabular-nums">
                {item.value}
                {item.unit ? (
                  <span className="ml-1 text-xs font-normal">{item.unit}</span>
                ) : null}
              </dd>
            </div>
          ))}
        </dl>
      );
    case "task_list":
    case "timeline":
      if (!data.items.length) return <EmptyData />;
      return (
        <ol className="space-y-2">
          {data.items.map((item, i) => (
            <li
              key={i}
              className="jv-d1 flex flex-wrap items-start justify-between gap-2 rounded-xl p-3"
            >
              <div className="min-w-0">
                <p className="text-sm font-medium">{item.label}</p>
                {"time" in item ? (
                  <p className="text-xs text-cd-muted">{String(item.time)}</p>
                ) : null}
                {item.detail ? (
                  <p className="mt-1 text-xs text-cd-muted">{item.detail}</p>
                ) : null}
              </div>
              {item.status ? <StatusPill state={item.status} /> : null}
            </li>
          ))}
        </ol>
      );
    case "checklist":
      if (!data.items.length) return <EmptyData />;
      return (
        <ul className="space-y-2">
          {data.items.map((item, i) => (
            <li key={i} className="flex items-start gap-2 text-sm">
              {item.checked ? (
                <CheckCircle2
                  className="mt-0.5 size-4 shrink-0 text-cd-ok"
                  aria-label="Completed"
                />
              ) : (
                <Circle
                  className="mt-0.5 size-4 shrink-0 text-cd-muted"
                  aria-label="Not completed"
                />
              )}
              <div>
                {item.label}
                {item.detail ? (
                  <p className="text-xs text-cd-muted">{item.detail}</p>
                ) : null}
              </div>
            </li>
          ))}
        </ul>
      );
    case "chart": {
      if (!data.points.length) return <EmptyData />;
      const min = Math.min(0, ...data.points.map((p) => p.value));
      const max = Math.max(0, ...data.points.map((p) => p.value));
      // Scaling by magnitude avoids overflow at extreme finite values.
      const magnitude = Math.max(Math.abs(min), Math.abs(max), 1);
      const lo = min / magnitude,
        hi = max / magnitude,
        span = hi - lo || 1;
      const position = (value: number) => (value / magnitude - lo) / span;
      return (
        <div className="space-y-3">
          {kind === "line" ? (
            <svg
              viewBox="0 0 320 140"
              role="img"
              aria-label={`Line chart, ${data.points.length} values ${unit}`}
              className="w-full rounded-xl bg-cd-surface-2 text-cd-signal"
            >
              <line
                x1="12"
                x2="308"
                y1={128 - 116 * position(0)}
                y2={128 - 116 * position(0)}
                stroke="currentColor"
                opacity=".3"
              />
              <polyline
                points={data.points
                  .map(
                    (p, i) =>
                      `${12 + (296 * i) / Math.max(data.points.length - 1, 1)},${128 - 116 * position(p.value)}`,
                  )
                  .join(" ")}
                fill="none"
                stroke="currentColor"
                strokeWidth="2.5"
              />
              {data.points.length === 1 ? (
                <circle
                  cx="12"
                  cy={128 - 116 * position(data.points[0]!.value)}
                  r="3"
                  fill="currentColor"
                />
              ) : null}
            </svg>
          ) : (
            <div className="space-y-2">
              {data.points.map((p, i) => (
                <div
                  key={i}
                  className="grid grid-cols-[minmax(60px,1fr)_minmax(0,2fr)] items-center gap-2 text-xs"
                >
                  <span className="truncate" title={p.label}>
                    {p.label}
                  </span>
                  <div className="relative h-6 rounded-md bg-cd-surface-2">
                    <div
                      className="absolute inset-y-0 w-px bg-cd-line-strong"
                      style={{ left: `${position(0) * 100}%` }}
                    />
                    <div
                      className="absolute inset-y-1 rounded-sm bg-cd-signal/70"
                      style={{
                        left: `${Math.min(position(0), position(p.value)) * 100}%`,
                        width: `${Math.abs(position(p.value) - position(0)) * 100}%`,
                      }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
          <details className="rounded-lg border border-cd-line p-2 text-xs">
            <summary className="cursor-pointer text-cd-muted">
              Exact values {unit ? `(${unit})` : ""}
            </summary>
            <dl className="mt-2 grid grid-cols-[minmax(0,1fr)_auto] gap-x-3 gap-y-1">
              {data.points.map((p, i) => (
                <div key={i} className="contents">
                  <dt>{p.label}</dt>
                  <dd className="tabular-nums">{p.value}</dd>
                </div>
              ))}
            </dl>
          </details>
        </div>
      );
    }
    case "map":
      if (!data.points.length) return <EmptyData />;
      return (
        <div className="space-y-2">
          <svg
            viewBox="0 0 360 180"
            role="img"
            aria-label="Geographic coordinate plot, not a road map"
            className="w-full rounded-xl bg-cd-surface-2 text-cd-signal"
          >
            <g stroke="currentColor" opacity=".18">
              {[0, 90, 180, 270, 360].map((x) => (
                <line key={x} x1={x} x2={x} y1="0" y2="180" />
              ))}
              {[0, 45, 90, 135, 180].map((y) => (
                <line key={y} x1="0" x2="360" y1={y} y2={y} />
              ))}
            </g>
            {data.points.map((p, i) => (
              <circle
                key={i}
                cx={p.lng + 180}
                cy={90 - p.lat}
                r="3.5"
                fill="currentColor"
              >
                <title>{p.label}</title>
              </circle>
            ))}
          </svg>
          <p className="text-xs text-cd-muted">
            Coordinate plot · not a navigational map
            {attribution ? ` · ${attribution}` : ""}
          </p>
          <ul className="space-y-1 text-xs">
            {data.points.map((p, i) => (
              <li key={i} className="flex items-center gap-2">
                <MapPin className="size-3 shrink-0" aria-hidden="true" />
                {p.label}: {p.lat}, {p.lng}
              </li>
            ))}
          </ul>
        </div>
      );
    case "architecture_diagram":
      if (!data.nodes.length) return <EmptyData />;
      return (
        <div className="space-y-3">
          <ul className="flex flex-wrap gap-2">
            {data.nodes.map((node) => (
              <li
                key={node.id}
                className="jv-d1 rounded-lg px-3 py-2 text-sm font-medium"
              >
                {node.label}
              </li>
            ))}
          </ul>
          {data.edges.length ? (
            <ul className="space-y-2">
              {data.edges.map((edge, i) => (
                <li
                  key={i}
                  className="jv-d1 flex flex-wrap items-center gap-2 rounded-xl p-2 text-xs"
                >
                  <span>
                    {data.nodes.find((n) => n.id === edge.from)?.label}
                  </span>
                  <ArrowRight
                    className="size-4 shrink-0 text-cd-signal"
                    aria-label="connects to"
                  />
                  <span>{data.nodes.find((n) => n.id === edge.to)?.label}</span>
                  {edge.label ? (
                    <span className="text-cd-muted">· {edge.label}</span>
                  ) : null}
                </li>
              ))}
            </ul>
          ) : (
            <p className="text-xs text-cd-muted">No connections supplied.</p>
          )}
        </div>
      );
  }
}

function EmptyData() {
  return <p className="text-sm text-cd-muted">No data returned.</p>;
}
