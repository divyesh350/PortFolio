/**
 * @file today-snapshot.tsx
 * @description Collapsible Today Snapshot rail for JARVIS Center (goals, habits, tasks).
 */

"use client";

import { useState, useTransition } from "react";
import Link from "next/link";
import { ChevronDown, Check, Plus } from "lucide-react";
import { cn } from "@/lib/cn";
import { GoalProgressRing } from "@/components/admin/life-os/goal-progress-ring";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  createQuickCalendarEventAction,
  getTodayCalendarAgendaAction,
  toggleHabitAction,
  toggleWorkspaceTaskCompleteAction,
} from "@/server/actions/jarvis-phase2.actions";
import type { HabitItemStatus } from "@/server/jarvis/habit-repository";

export interface TodaySnapshotGoal {
  title: string;
  progressPct: number;
}

export interface TodaySnapshotTask {
  id: string;
  title: string;
  projectTitle: string | null;
}

export interface TodaySnapshotCalendarEvent {
  calendarLabel: "Primary" | "JARVIS OS";
  summary: string;
  startIst: string;
  endIst: string;
  location?: string | null;
}

interface TodaySnapshotProps {
  goals: TodaySnapshotGoal[];
  habits: HabitItemStatus[];
  tasks: TodaySnapshotTask[];
  googleCalendarConnected?: boolean;
  calendarEvents?: TodaySnapshotCalendarEvent[];
  onCalendarEventsUpdated?: (events: TodaySnapshotCalendarEvent[]) => void;
  onHabitsUpdated: (habits: HabitItemStatus[]) => void;
  onTaskCompleted?: (taskId: string) => void;
  className?: string;
}

function toIstIsoFromDatetimeLocal(value: string): string {
  if (!value.includes("T")) return value;
  const [date, time] = value.split("T");
  const withSec = time.length === 5 ? `${time}:00` : time;
  return `${date}T${withSec}+05:30`;
}

export function TodaySnapshot({
  goals,
  habits,
  tasks,
  googleCalendarConnected = false,
  calendarEvents = [],
  onCalendarEventsUpdated,
  onHabitsUpdated,
  onTaskCompleted,
  className,
}: TodaySnapshotProps) {
  const [open, setOpen] = useState(true);
  const [isPending, startTransition] = useTransition();
  const [eventTitle, setEventTitle] = useState("");
  const [eventStart, setEventStart] = useState("");
  const [eventEnd, setEventEnd] = useState("");
  const [eventTarget, setEventTarget] = useState<"primary" | "jarvis_os">(
    "primary",
  );
  const [calendarError, setCalendarError] = useState<string | null>(null);

  const topGoals = goals.slice(0, 3);
  const topTasks = tasks.filter((t) => t.title).slice(0, 3);

  const handleHabitTap = (habit: HabitItemStatus) => {
    const next = !habit.completedToday;
    onHabitsUpdated(
      habits.map((h) =>
        h.name === habit.name ? { ...h, completedToday: next } : h,
      ),
    );
    startTransition(async () => {
      const res = await toggleHabitAction(habit.name, next);
      if (res.success && res.habits) onHabitsUpdated(res.habits);
    });
  };

  const handleTaskComplete = (taskId: string) => {
    startTransition(async () => {
      const res = await toggleWorkspaceTaskCompleteAction(taskId, true);
      if (res.success) {
        onTaskCompleted?.(taskId);
      }
    });
  };

  return (
    <section
      data-testid="today-snapshot"
      className={cn(
        "rounded-xl border border-line bg-surface/80 overflow-hidden",
        className,
      )}
    >
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="w-full flex items-center justify-between gap-2 px-4 py-3 text-left hover:bg-bg/40 transition-colors focus-visible:outline-2 focus-visible:outline-arc"
        aria-expanded={open}
      >
        <div>
          <span className="text-[10px] font-mono uppercase tracking-wider text-mute">
            Today Snapshot
          </span>
          <p className="font-display text-sm font-bold text-ink">
            Goals · Habits · Calendar · Tasks
          </p>
        </div>
        <ChevronDown
          className={cn(
            "size-4 text-mute transition-transform",
            open && "rotate-180",
          )}
          aria-hidden
        />
      </button>

      {open && (
        <div className="border-t border-line/70 px-4 py-3 space-y-4">
          <SnapshotBlock
            title="Active goals"
            href="/admin/goals"
            empty="No active goals yet."
            isEmpty={topGoals.length === 0}
          >
            {topGoals.map((g) => (
              <SnapshotRow key={g.title} className="gap-2.5">
                <GoalProgressRing
                  progressPct={g.progressPct}
                  size="sm"
                  accentCssVar="var(--color-gold)"
                />
                <span className="text-xs font-medium text-ink line-clamp-2">
                  {g.title}
                </span>
              </SnapshotRow>
            ))}
          </SnapshotBlock>

          <SnapshotBlock
            title="Today's habits"
            href="/admin/habits"
            empty="No habits configured."
            isEmpty={habits.length === 0}
          >
            <div className="flex flex-wrap gap-1.5">
              {habits.slice(0, 8).map((h) => (
                <button
                  key={h.name}
                  type="button"
                  disabled={isPending}
                  onClick={() => handleHabitTap(h)}
                  className={cn(
                    "rounded-full border px-2.5 py-1 text-[10px] font-mono uppercase tracking-wide transition-colors",
                    h.completedToday
                      ? "border-arc/50 bg-arc/10 text-arc"
                      : "border-line bg-bg/50 text-mute hover:border-gold/40",
                  )}
                >
                  {h.completedToday ? "✓ " : ""}
                  {h.name}
                </button>
              ))}
            </div>
          </SnapshotBlock>

          <div className="space-y-2">
            <div className="flex items-center justify-between gap-2">
              <span className="text-[10px] font-mono uppercase tracking-wider text-mute">
                Today&apos;s calendar
              </span>
              <Link
                href="/admin/settings"
                className="text-[10px] font-mono text-arc hover:underline"
              >
                Open →
              </Link>
            </div>
            {!googleCalendarConnected ? (
              <p className="text-[11px] text-mute">
                Connect Google Workspace in Settings to see today&apos;s agenda.
              </p>
            ) : (
              <>
                {calendarEvents.length === 0 ? (
                  <p className="text-[11px] text-mute">
                    Your day is clear on Primary and JARVIS OS.
                  </p>
                ) : (
                  <ul className="space-y-2">
                    {calendarEvents.slice(0, 8).map((ev, idx) => (
                      <li
                        key={`${ev.summary}-${ev.startIst}-${idx}`}
                        className="text-xs text-ink leading-snug"
                      >
                        <span className="font-mono text-[10px] text-mute">
                          {ev.calendarLabel}
                        </span>
                        <p className="font-medium">{ev.summary}</p>
                        <p className="text-[10px] font-mono text-mute">
                          {ev.startIst}
                          {ev.endIst && ev.endIst !== ev.startIst
                            ? ` – ${ev.endIst}`
                            : ""}
                        </p>
                      </li>
                    ))}
                  </ul>
                )}
                <form
                  className="mt-3 space-y-2 border-t border-line/60 pt-3"
                  onSubmit={(e) => {
                    e.preventDefault();
                    setCalendarError(null);
                    startTransition(async () => {
                      const res = await createQuickCalendarEventAction({
                        summary: eventTitle,
                        startIso: toIstIsoFromDatetimeLocal(eventStart),
                        endIso: eventEnd
                          ? toIstIsoFromDatetimeLocal(eventEnd)
                          : undefined,
                        calendarTarget: eventTarget,
                      });
                      if (!res.success) {
                        setCalendarError(
                          res.error ?? "Could not create event.",
                        );
                        return;
                      }
                      setEventTitle("");
                      setEventStart("");
                      setEventEnd("");
                      const refreshed = await getTodayCalendarAgendaAction();
                      if (refreshed.success) {
                        onCalendarEventsUpdated?.(
                          refreshed.items.map((item) => ({
                            calendarLabel: item.calendarLabel,
                            summary: item.summary,
                            startIst: item.startIst,
                            endIst: item.endIst,
                            location: item.location,
                          })),
                        );
                      }
                    });
                  }}
                >
                  <p className="text-[10px] font-mono uppercase tracking-wider text-mute flex items-center gap-1">
                    <Plus className="size-3" aria-hidden />
                    Quick add event
                  </p>
                  <Input
                    value={eventTitle}
                    onChange={(e) => setEventTitle(e.target.value)}
                    placeholder="Event title"
                    className="h-8 text-xs font-mono"
                  />
                  <div className="grid grid-cols-2 gap-2">
                    <Input
                      type="datetime-local"
                      value={eventStart}
                      onChange={(e) => setEventStart(e.target.value)}
                      className="h-8 text-[10px] font-mono"
                      aria-label="Start"
                    />
                    <Input
                      type="datetime-local"
                      value={eventEnd}
                      onChange={(e) => setEventEnd(e.target.value)}
                      className="h-8 text-[10px] font-mono"
                      aria-label="End"
                    />
                  </div>
                  <select
                    value={eventTarget}
                    onChange={(e) =>
                      setEventTarget(
                        e.target.value === "jarvis_os"
                          ? "jarvis_os"
                          : "primary",
                      )
                    }
                    className="h-8 w-full rounded-md border border-line bg-bg px-2 text-[10px] font-mono text-ink"
                  >
                    <option value="primary">Primary calendar</option>
                    <option value="jarvis_os">JARVIS OS calendar</option>
                  </select>
                  {calendarError ? (
                    <p className="text-[10px] font-mono text-danger">
                      {calendarError}
                    </p>
                  ) : null}
                  <Button
                    type="submit"
                    size="sm"
                    disabled={isPending || !eventTitle.trim() || !eventStart}
                    className="h-8 w-full font-mono text-xs"
                  >
                    Add to Google Calendar
                  </Button>
                </form>
              </>
            )}
          </div>

          <SnapshotBlock
            title="Open tasks"
            href="/admin/workspace"
            empty="No open tasks."
            isEmpty={topTasks.length === 0}
          >
            <ul className="space-y-2">
              {topTasks.map((t) => (
                <li key={t.id} className="flex items-start gap-2">
                  <button
                    type="button"
                    disabled={isPending}
                    onClick={() => handleTaskComplete(t.id)}
                    className="mt-0.5 size-4 shrink-0 rounded border border-line flex items-center justify-center hover:border-arc focus-visible:outline-2 focus-visible:outline-arc"
                    aria-label={`Complete ${t.title}`}
                  >
                    <Check className="size-2.5 text-arc opacity-0 hover:opacity-100" />
                  </button>
                  <div className="min-w-0">
                    <p className="text-xs text-ink leading-snug truncate">
                      {t.title}
                    </p>
                    {t.projectTitle ? (
                      <p className="text-[10px] font-mono text-mute truncate">
                        {t.projectTitle}
                      </p>
                    ) : null}
                  </div>
                </li>
              ))}
            </ul>
          </SnapshotBlock>
        </div>
      )}
    </section>
  );
}

function SnapshotBlock({
  title,
  href,
  empty,
  isEmpty,
  children,
}: {
  title: string;
  href: string;
  empty: string;
  isEmpty: boolean;
  children: React.ReactNode;
}) {
  return (
    <div className="space-y-2">
      <div className="flex items-center justify-between gap-2">
        <span className="text-[10px] font-mono uppercase tracking-wider text-mute">
          {title}
        </span>
        <Link
          href={href}
          className="text-[10px] font-mono text-arc hover:underline"
        >
          Open →
        </Link>
      </div>
      {isEmpty ? <p className="text-[11px] text-mute">{empty}</p> : children}
    </div>
  );
}

function SnapshotRow({
  className,
  children,
}: {
  className?: string;
  children: React.ReactNode;
}) {
  return <div className={cn("flex items-center", className)}>{children}</div>;
}
