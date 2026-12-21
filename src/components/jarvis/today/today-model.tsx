import {
  BRAIN_REGIONS,
  type BrainRegionSpec,
  type LoomLeafSelection,
} from "@/components/jarvis/today/neural-core-canvas";
import type {
  ConnectedToolDto,
  TodaySnapshotDto,
  ToolCallEventDto,
} from "@/components/jarvis/types";
import Link from "next/link";
import { useEffect, useState } from "react";
export type InspectorState =
  | { kind: "region"; region: BrainRegionSpec }
  | { kind: "tool"; tool: ConnectedToolDto }
  | { kind: "loom"; loom: LoomLeafSelection }
  | { kind: "event"; event: ToolCallEventDto };
export const QUICK_PROMPTS = [
  "Log ₹500 lunch and remind me to hit the gym",
  "What do you remember about my resume?",
  "Show my open tasks and habits",
  "Run Job Scout",
] as const;
export const DEFAULT_REGION: BrainRegionSpec = BRAIN_REGIONS[1] ?? {
  id: "planner",
  name: "Planner",
  anatomy: "Prefrontal cortex",
  x: 0,
  y: 0.45,
  z: 0.89,
  description:
    "Structured multi-region fan-out splitting complex turns into parallel tasks.",
};
export function formatClock(timeZone: string, withSeconds: boolean): string {
  try {
    return new Intl.DateTimeFormat("en-GB", {
      timeZone,
      hour: "2-digit",
      minute: "2-digit",
      second: withSeconds ? "2-digit" : undefined,
      hour12: false,
    }).format(new Date());
  } catch {
    return "--:--";
  }
}
export function DailyBrief({
  snapshot,
  minutes,
}: {
  snapshot: TodaySnapshotDto;
  minutes: number;
}) {
  const info = snapshot.briefing;
  const [enabled, setEnabled] = useState(false);
  const [hidden, setHidden] = useState("");
  const [snooze, setSnooze] = useState(0);
  const [now, setNow] = useState(0);
  useEffect(() => {
    const tick = () => {
      setNow(Date.now());
      setEnabled(localStorage.getItem("jv.brief") === "on");
      setHidden(localStorage.getItem("jv.dismissed") ?? "");
      setSnooze(Number(localStorage.getItem("jv.snooze")));
    };
    tick();
    const timer = window.setInterval(tick, 60000);
    return () => window.clearInterval(timer);
  }, []);
  if (!info) return null;
  const habits = snapshot.pulse.habits;
  return (
    <div className="mt-3 border-t border-cd-line text-sm text-cd-text">
      <label className="flex min-h-11 items-center gap-2">
        <input
          type="checkbox"
          checked={enabled}
          onChange={(e) => {
            const checked = e.target.checked;
            localStorage.setItem("jv.brief", checked ? "on" : "off");
            setEnabled(checked);
          }}
        />
        Daily briefing · 8 am–9 pm IST
      </label>
      {enabled &&
        minutes >= 480 &&
        minutes < 1260 &&
        hidden !== info.day &&
        now >= snooze && (
          <div className="space-y-2">
            <p>
              {info.overdue
                ? "Review missed deadlines first."
                : "Check today’s commitments before taking on more work."}
            </p>
            <Link className="block underline" href="/life-os">
              {info.overdue} overdue · {info.dueToday} due today ·{" "}
              {info.upcoming} due in the next two days
            </Link>
            <p>
              {info.reminders} reminders today · {habits.completed}/
              {habits.total} habits completed
            </p>
            <div className="flex flex-wrap gap-3">
              <button
                type="button"
                className="min-h-11"
                onClick={() => {
                  const until = Date.now() + 3600000;
                  localStorage.setItem("jv.snooze", String(until));
                  setSnooze(until);
                }}
              >
                Snooze 1 hour
              </button>
              <button
                type="button"
                className="min-h-11"
                onClick={() => {
                  localStorage.setItem("jv.dismissed", info.day);
                  setHidden(info.day);
                }}
              >
                Dismiss today
              </button>
            </div>
          </div>
        )}
    </div>
  );
}
