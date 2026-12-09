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
      const res = await fetch(
        "/api/admin/state/summary?includeHealth=false&includeSetup=true",
        {
          cache: "no-store",
        },
      );
      if (!res.ok) throw new Error("Failed status fetch");
      return res.json();
    },
    staleTime: 180_000,
    refetchOnWindowFocus: false,
  });

  const liveCount = data?.services?.liveCount ?? 0;
  const totalCount = data?.services?.totalCount ?? 0;
  const errorsToday = data?.services?.errorsToday ?? 0;
  const hasErrors = errorsToday > 0 || (data?.services?.degradedCount ?? 0) > 0;
  const setupRemainingCount = data?.setup?.remainingCount ?? 0;

  let dotClass = "bg-cd-ok";
  let label = "Systems nominal";
  if (isLoading) {
    dotClass = "bg-cd-faint animate-pulse";
    label = "Checking systems...";
  } else if (isError) {
    dotClass = "bg-cd-bad";
    label = "Status unreachable";
  } else if (totalCount > 0 && hasErrors) {
    dotClass = "bg-cd-text";
    label =
      errorsToday > 0
        ? `${liveCount}/${totalCount} live · ${errorsToday} err`
        : `${liveCount}/${totalCount} live`;
  } else if (totalCount > 0) {
    dotClass = "bg-cd-ok";
    label = `${liveCount}/${totalCount} systems live`;
  }

  return (
    <Link
      href="/admin/usage"
      onClick={onNavigate}
      className="flex items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-surface px-2.5 py-2 text-xs text-cd-muted transition-colors hover:border-cd-line-strong hover:text-cd-text"
    >
      <span className="flex min-w-0 items-center gap-2">
        <span
          className={cn("size-1.5 shrink-0 rounded-full", dotClass)}
          aria-hidden="true"
        />
        <span className="truncate font-mono text-2xs tabular-nums">
          {label}
        </span>
      </span>
      {setupRemainingCount > 0 ? (
        <span className="shrink-0 rounded-sm bg-cd-surface-2 px-1.5 py-0.5 font-mono text-3xs text-cd-text tabular-nums">
          {setupRemainingCount}
        </span>
      ) : null}
    </Link>
  );
}
