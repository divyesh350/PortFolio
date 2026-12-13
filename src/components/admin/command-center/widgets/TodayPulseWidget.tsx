"use client";

import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";
import { WidgetShell } from "./MicroAppsWidget";

export function TodayPulseWidget({ pulse }: { pulse?: StateSummaryPayload }) {
  const tasks = pulse?.tasks?.open?.slice(0, 3) ?? [];

  return (
    <WidgetShell title="Today Pulse">
      <div className="space-y-3 text-sm">
        <section>
          <p className="text-xs tracking-wide text-ink-soft uppercase">Tasks</p>
          <ul className="mt-1 space-y-1">
            {tasks.map((t) => (
              <li key={t.id} className="text-ink">
                {t.title}
              </li>
            ))}
          </ul>
        </section>
        <section>
          <p className="text-xs tracking-wide text-ink-soft uppercase">
            Habits
          </p>
          <p className="font-mono text-xs tabular-nums">
            {pulse?.habits?.doneToday ?? 0}/{pulse?.habits?.total ?? 0} logged
          </p>
        </section>
        <section className="font-mono text-xs text-ink-soft tabular-nums">
          Setup items: {pulse?.setup?.remainingCount ?? 0}
        </section>
      </div>
    </WidgetShell>
  );
}
