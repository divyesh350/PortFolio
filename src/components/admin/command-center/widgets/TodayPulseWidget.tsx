"use client";

import { useState } from "react";
import Link from "next/link";
import { Activity } from "lucide-react";
import type { StateSummaryPayload } from "@/server/jarvis/state-query-service";
import { WidgetShell } from "./MicroAppsWidget";

async function quickAction(body: Record<string, unknown>) {
  const res = await fetch("/api/jarvis/actions/quick", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  return res.ok;
}

export function TodayPulseWidget({ pulse }: { pulse?: StateSummaryPayload }) {
  const tasks = pulse?.tasks?.open?.slice(0, 3) ?? [];
  const [done, setDone] = useState<Record<string, boolean>>({});
  const approvals =
    (pulse as { approvals?: { pending?: number } } | undefined)?.approvals
      ?.pending ?? 0;
  const remaining = pulse?.setup?.remainingCount ?? 0;

  async function toggleTask(id: string, checked: boolean) {
    setDone((d) => ({ ...d, [id]: checked }));
    const ok = await quickAction({
      kind: checked ? "task_complete" : "task_not_done",
      taskId: id,
    });
    if (!ok) setDone((d) => ({ ...d, [id]: !checked }));
  }

  const kpis = [
    { label: "Tasks", value: pulse?.tasks?.open?.length ?? 0 },
    {
      label: "Habits",
      value: `${pulse?.habits?.doneToday ?? 0}/${pulse?.habits?.total ?? 0}`,
    },
    { label: "Approvals", value: approvals },
  ];

  return (
    <WidgetShell title="Today Pulse" icon={Activity}>
      <div className="grid grid-cols-3 gap-2">
        {kpis.map((k) => (
          <div
            key={k.label}
            className="rounded-sm border border-line p-2 text-center"
          >
            <p className="font-mono text-lg text-ink tabular-nums">{k.value}</p>
            <p className="text-3xs tracking-wide text-ink-soft uppercase">
              {k.label}
            </p>
          </div>
        ))}
      </div>
      <ul className="mt-3 space-y-1.5">
        {tasks.map((t) => (
          <li key={t.id} className="flex items-center gap-2 text-sm text-ink">
            <input
              type="checkbox"
              checked={Boolean(done[t.id])}
              onChange={(e) => void toggleTask(t.id, e.target.checked)}
              className="size-3.5 accent-current"
            />
            <span className={`truncate ${done[t.id] ? "line-through" : ""}`}>
              {t.title}
            </span>
          </li>
        ))}
      </ul>
      {remaining > 0 ? (
        <Link
          href="/admin/onboarding"
          className="mt-3 inline-block font-mono text-xs whitespace-nowrap text-ink-soft hover:text-ink"
        >
          {remaining} setup items remaining →
        </Link>
      ) : null}
    </WidgetShell>
  );
}
