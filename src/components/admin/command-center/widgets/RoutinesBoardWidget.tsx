"use client";

import Link from "next/link";
import type { RoutineCard } from "../types";
import { WidgetShell } from "./MicroAppsWidget";

export function RoutinesBoardWidget({ routines }: { routines: RoutineCard[] }) {
  return (
    <WidgetShell title="Routines Board">
      <ul className="space-y-2">
        {routines.map((routine) => (
          <li
            key={routine.id}
            className="flex items-center justify-between gap-2 border-b border-line pb-2 text-sm"
          >
            <div>
              <p className="font-medium text-ink">{routine.name}</p>
              <p className="text-xs text-ink-soft">
                {routine.startTime} IST · {routine.kind}
                {routine.skillSlug ? ` · /${routine.skillSlug}` : ""}
              </p>
            </div>
            <span className="font-mono text-xs text-ink-soft uppercase tabular-nums">
              {routine.isPaused ? "Paused" : "Scheduled"}
            </span>
          </li>
        ))}
      </ul>
      <Link
        href="/admin/schedules"
        className="mt-3 inline-block rounded-sm border border-line px-2 py-1 font-mono text-xs text-ink-soft hover:text-ink"
      >
        Pause / Run Now in Schedules
      </Link>
    </WidgetShell>
  );
}
