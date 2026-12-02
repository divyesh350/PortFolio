/**
 * @file StatusChip.tsx
 * @description Compact live service-health indicator mounted in the sidebar footer
 *              querying `/api/admin/state/summary` without cluttering page headers.
 */

"use client";

import Link from "next/link";
import { useQuery } from "@tanstack/react-query";
import { cn } from "@/lib/cn";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";

export function StatusChip({ onNavigate }: { onNavigate?: () => void }) {
  const { data, isLoading, isError } = useQuery<StateSummaryPayload>({
    queryKey: ["admin-state-summary", "shell-status"],
    queryFn: async () => {
      const res = await fetch("/api/admin/state/summary?includeHealth=true", {
        cache: "no-store",
      });
      if (!res.ok) throw new Error("Failed status fetch");
      return res.json();
    },
    staleTime: 60_000,
    refetchOnWindowFocus: false,
  });

  const liveCount = data?.services.liveCount ?? 0;
  const totalCount = data?.services.totalCount ?? 0;
  const errorsToday = data?.services.errorsToday ?? 0;
  const hasErrors = errorsToday > 0 || (data?.services.degradedCount ?? 0) > 0;

  let dotClass = "bg-[var(--cd-ok,#4ade80)]";
  let label = "Systems nominal";
  if (isLoading) {
    dotClass = "bg-[var(--cd-faint,#7d7d86)] animate-pulse";
    label = "Checking systems...";
  } else if (isError) {
    dotClass = "bg-[var(--cd-bad,#f87171)]";
    label = "Status unreachable";
  } else if (totalCount > 0 && hasErrors) {
    dotClass = "bg-[var(--cd-signal,#f5a524)]";
    label =
      errorsToday > 0
        ? `${liveCount}/${totalCount} live · ${errorsToday} err`
        : `${liveCount}/${totalCount} live`;
  } else if (totalCount > 0) {
    dotClass = "bg-[var(--cd-ok,#4ade80)]";
    label = `${liveCount}/${totalCount} systems live`;
  }

  return (
    <Link
      href="/admin/settings"
      onClick={onNavigate}
      className="flex items-center justify-between gap-2 rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] px-2.5 py-2 text-xs text-[var(--cd-muted,#9b9ba3)] transition-colors hover:border-[var(--cd-line-strong,#2e2e33)] hover:text-[var(--cd-text,#e9e9e7)]"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          className={cn("h-1.5 w-1.5 shrink-0 rounded-full", dotClass)}
          aria-hidden="true"
        />
        <span className="truncate font-mono text-[11px] tabular-nums">
          {label}
        </span>
      </span>
      {data && data.setup.remainingCount > 0 ? (
        <span className="shrink-0 rounded bg-[var(--cd-surface-2,#17171b)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--cd-signal,#f5a524)] tabular-nums">
          {data.setup.remainingCount}
        </span>
      ) : null}
    </Link>
  );
}
