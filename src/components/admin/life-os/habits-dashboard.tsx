/**
 * @file habits-dashboard.tsx
 * @description Interactive Habit Studio client dashboard for `/admin/habits`.
 *              Renders KPI strip (`Today Completed`, `Best Active Streak`, `Weekly Adherence`,
 *              `New Habit`), Monday–Sunday Asia/Kolkata check-in grid with 1-tap day toggles,
 *              90-day consistency heatmap using `--color-emerald` and `--color-gold`,
 *              New Habit modal, and Habit Inspector drawer.
 *
 * @responsibilities
 * - Display today's habit completion count, best active streak, weekly adherence, and New Habit CTA.
 * - Toggle today or past IST calendar cells via `/api/admin/life-os/habits/[id]/log` while
 *   keeping future dates visibly disabled.
 * - Render accessible 90-day IST heatmap with hover/focus/click inspection details.
 * - Manage creating and editing HabitDefinition rows via modal and slide-over drawer.
 *
 * @dependencies
 * - react: useId, useMemo, useState
 * - lucide-react: CalendarCheck2, Check, Flame, Plus, Sparkles, Target
 * - src/components/admin/page-header.tsx
 * - src/components/admin/life-os/*
 * - src/components/ui/*
 * - src/server/jarvis/life-os/*
 *
 * @usedBy
 * - src/app/admin/(dashboard)/habits/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useId, useMemo, useState, type CSSProperties } from "react";
import { CalendarCheck2, Check, Flame, Plus, Target } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import {
  SHORT_WEEKDAY_KEYS,
  WEEKDAY_SHORT_LABELS,
  type HabitHeatmapCell,
  type ShortWeekdayKey,
} from "@/server/jarvis/life-os/habit-calendar";
import type {
  HabitsStudioPayload,
  HydratedStudioHabit,
} from "@/server/jarvis/life-os/habits-service";
import {
  HABIT_CADENCES,
  type HabitCadence,
} from "@/server/jarvis/life-os/life-os-schemas";
import { HabitDetailDrawer } from "./habit-detail-drawer";
import { getAreaColorTheme, HORIZON_LABELS } from "./life-os-tokens";
import { NativeOverlayDialog } from "./native-dialog";

interface HabitsDashboardProps {
  initialData: HabitsStudioPayload;
}

const HEATMAP_DAY_OFFSET: Record<ShortWeekdayKey, number> = {
  mon: 0,
  tue: 1,
  wed: 2,
  thu: 3,
  fri: 4,
  sat: 5,
  sun: 6,
};

function getHeatmapCellStyle(intensity: 0 | 1 | 2 | 3 | 4): CSSProperties {
  switch (intensity) {
    case 4:
      return {
        backgroundColor: "var(--color-gold)",
        borderColor: "var(--color-gold)",
      };
    case 3:
      return {
        backgroundColor:
          "color-mix(in srgb, var(--color-emerald) 85%, var(--color-bg))",
        borderColor: "var(--color-emerald)",
      };
    case 2:
      return {
        backgroundColor:
          "color-mix(in srgb, var(--color-emerald) 55%, var(--color-bg))",
        borderColor:
          "color-mix(in srgb, var(--color-emerald) 70%, transparent)",
      };
    case 1:
      return {
        backgroundColor:
          "color-mix(in srgb, var(--color-emerald) 28%, var(--color-bg))",
        borderColor:
          "color-mix(in srgb, var(--color-emerald) 45%, transparent)",
      };
    default:
      return {
        backgroundColor: "var(--color-bg)",
        borderColor: "var(--color-line)",
      };
  }
}

function formatCadenceSummary(habit: HydratedStudioHabit): string {
  if (habit.cadence === "daily") {
    return `Daily · ${habit.targetPerWeek}/wk`;
  }
  if (habit.cadence === "weekdays") {
    return `Weekdays · ${habit.targetPerWeek}/wk`;
  }
  const days = habit.scheduledDays
    .map((d) => WEEKDAY_SHORT_LABELS[d])
    .join("/");
  return days
    ? `${days} · ${habit.targetPerWeek}/wk`
    : `${habit.targetPerWeek}/wk`;
}

export function HabitsDashboard({ initialData }: HabitsDashboardProps) {
  const [studio, setStudio] = useState<HabitsStudioPayload>(initialData);
  const [selectedHabitId, setSelectedHabitId] = useState<string | null>(null);
  const [togglingKey, setTogglingKey] = useState<string | null>(null);
  const [statusError, setStatusError] = useState<string | null>(null);
  const [inspectedCell, setInspectedCell] = useState<HabitHeatmapCell | null>(
    () => initialData.heatmap[initialData.heatmap.length - 1] ?? null,
  );

  // New Habit modal state
  const [newOpen, setNewOpen] = useState(false);
  const newFormId = useId();
  const [newName, setNewName] = useState("");
  const [newDescription, setNewDescription] = useState("");
  const [newCadence, setNewCadence] = useState<HabitCadence>("daily");
  const [newScheduledDays, setNewScheduledDays] = useState<ShortWeekdayKey[]>([
    ...SHORT_WEEKDAY_KEYS,
  ]);
  const [newTargetPerWeek, setNewTargetPerWeek] = useState(7);
  const [newAreaId, setNewAreaId] = useState("");
  const [newGoalId, setNewGoalId] = useState("");
  const [creating, setCreating] = useState(false);
  const [createError, setCreateError] = useState<string | null>(null);

  const selectedHabit = useMemo(
    () => studio.habits.find((h) => h.id === selectedHabitId) ?? null,
    [studio.habits, selectedHabitId],
  );

  // Organize 90-day heatmap into Mon–Sun week columns
  const heatmapColumns = useMemo(() => {
    const cells = studio.heatmap;
    if (cells.length === 0) return [];
    const leadingEmpty = HEATMAP_DAY_OFFSET[cells[0]!.dayKey] ?? 0;
    const padded: Array<HabitHeatmapCell | null> = [
      ...Array.from({ length: leadingEmpty }, () => null),
      ...cells,
    ];
    const columns: Array<Array<HabitHeatmapCell | null>> = [];
    for (let i = 0; i < padded.length; i += 7) {
      const slice = padded.slice(i, i + 7);
      while (slice.length < 7) slice.push(null);
      columns.push(slice);
    }
    return columns;
  }, [studio.heatmap]);

  const handleToggleCell = async (
    habit: HydratedStudioHabit,
    dateKey: string,
    currentlyCompleted: boolean,
    isFuture: boolean,
  ) => {
    if (isFuture) return;
    const lockKey = `${habit.id}:${dateKey}`;
    setTogglingKey(lockKey);
    setStatusError(null);

    const nextCompleted = !currentlyCompleted;

    // Optimistic update on the tapped cell
    setStudio((prev) => ({
      ...prev,
      habits: prev.habits.map((h) => {
        if (h.id !== habit.id) return h;
        return {
          ...h,
          weeklyRow: {
            ...h.weeklyRow,
            cells: h.weeklyRow.cells.map((c) =>
              c.dateKey === dateKey ? { ...c, completed: nextCompleted } : c,
            ),
          },
        };
      }),
    }));

    try {
      const res = await fetch(`/api/admin/life-os/habits/${habit.id}/log`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ dateKey, completed: nextCompleted }),
      });
      const json = (await res.json()) as {
        error?: string;
        studio?: HabitsStudioPayload;
      };
      if (!res.ok) {
        throw new Error(json.error || "Failed to update habit log.");
      }
      if (json.studio) {
        setStudio(json.studio);
        const matchingCell = json.studio.heatmap.find(
          (c) => c.dateKey === dateKey,
        );
        if (matchingCell) {
          setInspectedCell(matchingCell);
        }
      }
    } catch (err) {
      setStatusError(
        err instanceof Error ? err.message : "Failed to toggle habit day.",
      );
      // Re-sync cleanly on error
      const refreshRes = await fetch("/api/admin/life-os/habits", {
        cache: "no-store",
      }).catch(() => null);
      if (refreshRes?.ok) {
        const refreshed = (await refreshRes.json()) as HabitsStudioPayload;
        setStudio(refreshed);
      }
    } finally {
      setTogglingKey(null);
    }
  };

  const handleNewCadenceChange = (next: HabitCadence) => {
    setNewCadence(next);
    if (next === "daily") {
      setNewScheduledDays([...SHORT_WEEKDAY_KEYS]);
      setNewTargetPerWeek(7);
    } else if (next === "weekdays") {
      setNewScheduledDays(["mon", "tue", "wed", "thu", "fri"]);
      setNewTargetPerWeek(5);
    } else if (newScheduledDays.length === 0 || newScheduledDays.length === 7) {
      setNewScheduledDays(["mon", "wed", "fri"]);
      setNewTargetPerWeek(3);
    }
  };

  const toggleNewCustomDay = (day: ShortWeekdayKey) => {
    setNewCadence("custom");
    setNewScheduledDays((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(day)) nextSet.delete(day);
      else nextSet.add(day);
      const ordered = SHORT_WEEKDAY_KEYS.filter((k) => nextSet.has(k));
      if (ordered.length > 0) setNewTargetPerWeek(ordered.length);
      return ordered;
    });
  };

  const resetNewModal = () => {
    setNewName("");
    setNewDescription("");
    setNewCadence("daily");
    setNewScheduledDays([...SHORT_WEEKDAY_KEYS]);
    setNewTargetPerWeek(7);
    setNewAreaId("");
    setNewGoalId("");
    setCreateError(null);
  };

  const handleCreateHabit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newName.trim()) {
      setCreateError("Habit name is required.");
      return;
    }
    if (newCadence === "custom" && newScheduledDays.length === 0) {
      setCreateError("Select at least one weekday for custom cadence.");
      return;
    }

    setCreating(true);
    setCreateError(null);

    try {
      const res = await fetch("/api/admin/life-os/habits", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: newName.trim(),
          description: newDescription.trim() || null,
          cadence: newCadence,
          scheduledDays:
            newCadence === "daily"
              ? [...SHORT_WEEKDAY_KEYS]
              : newCadence === "weekdays"
                ? ["mon", "tue", "wed", "thu", "fri"]
                : newScheduledDays,
          targetPerWeek: newTargetPerWeek,
          areaId: newAreaId || null,
          goalId: newGoalId || null,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        studio?: HabitsStudioPayload;
      };
      if (!res.ok) {
        setCreateError(json.error || "Failed to create habit.");
        return;
      }
      if (json.studio) {
        setStudio(json.studio);
        setInspectedCell(
          json.studio.heatmap[json.studio.heatmap.length - 1] ?? null,
        );
      }
      resetNewModal();
      setNewOpen(false);
    } catch {
      setCreateError("Network error while creating habit.");
    } finally {
      setCreating(false);
    }
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="LIFE OS"
        title="Habits"
        description="Weekly Asia/Kolkata check-in matrix, 90-day consistency heatmap, and cadence tracking."
        actions={
          <Button
            type="button"
            size="sm"
            onClick={() => {
              resetNewModal();
              setNewOpen(true);
            }}
            className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 gap-1.5"
          >
            <Plus className="size-3.5" aria-hidden="true" />
            New Habit
          </Button>
        }
      />

      {/* KPI Strip */}
      <section
        aria-label="Habit key metrics"
        className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3.5"
      >
        <article className="rounded-xl border border-line bg-surface/85 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
            <span>Today Completed</span>
            <CalendarCheck2
              className="size-3.5 text-emerald"
              aria-hidden="true"
            />
          </div>
          <p className="font-display text-3xl font-black text-ink tabular-nums">
            {studio.kpis.totalActiveHabits > 0
              ? `${studio.kpis.todayCompletedCount}/${studio.kpis.totalActiveHabits}`
              : "0/0"}
          </p>
          <p className="text-[11px] font-mono text-mute">
            {studio.kpis.totalActiveHabits === 0
              ? "No habits configured yet"
              : studio.kpis.todayCompletedCount ===
                  studio.kpis.totalActiveHabits
                ? "All active habits done today"
                : "Asia/Kolkata daily window"}
          </p>
        </article>

        <article className="rounded-xl border border-line bg-surface/85 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
            <span>Best Active Streak</span>
            <Flame className="size-3.5 text-gold" aria-hidden="true" />
          </div>
          <p className="font-display text-3xl font-black text-gold tabular-nums">
            {studio.kpis.bestActiveStreak}d
          </p>
          <p className="text-[11px] font-mono text-mute">
            Consecutive IST calendar days
          </p>
        </article>

        <article className="rounded-xl border border-line bg-surface/85 p-4 space-y-1.5">
          <div className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-mute">
            <span>Weekly Adherence</span>
            <Target className="size-3.5 text-arc" aria-hidden="true" />
          </div>
          <p className="font-display text-3xl font-black text-ink tabular-nums">
            {studio.kpis.weeklyAdherencePct}%
          </p>
          <p className="text-[11px] font-mono text-mute tabular-nums">
            {studio.kpis.completedScheduledCells}/
            {studio.kpis.totalScheduledCells} scheduled cells
          </p>
        </article>

        <button
          type="button"
          onClick={() => {
            resetNewModal();
            setNewOpen(true);
          }}
          className="group rounded-xl border border-dashed border-gold/45 bg-gold/5 hover:bg-gold/10 p-4 text-left transition-colors cursor-pointer flex flex-col justify-between space-y-2 focus-visible:outline-2 focus-visible:outline-gold"
        >
          <div className="flex items-center justify-between w-full text-[11px] font-mono uppercase tracking-wider text-gold">
            <span>Habit Studio</span>
            <Plus className="size-4" aria-hidden="true" />
          </div>
          <div>
            <p className="font-display text-2xl font-black uppercase text-ink group-hover:text-gold transition-colors">
              + New Habit
            </p>
            <p className="text-[11px] font-mono text-mute">
              Daily, weekdays, or custom cadence
            </p>
          </div>
        </button>
      </section>

      {statusError && (
        <p
          role="alert"
          className="rounded-lg border border-danger/50 bg-danger/10 px-4 py-2.5 text-xs font-mono text-danger"
        >
          {statusError}
        </p>
      )}

      {/* Monday–Sunday Check-in Grid */}
      <section className="rounded-xl border border-line bg-surface/85 p-4 sm:p-5 space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
          <div>
            <h2 className="font-display text-lg font-bold uppercase tracking-wider text-ink">
              This Week (Mon–Sun · IST)
            </h2>
            <p className="text-[11px] font-mono text-mute">
              One tap logs or unlogs today or any past day. Future days stay
              locked.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-3 text-[10px] font-mono text-mute">
            <span className="inline-flex items-center gap-1.5">
              <span className="size-3 rounded border border-emerald/50 bg-emerald/20 inline-block" />
              Done
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-3 rounded border border-line bg-bg inline-block" />
              Scheduled
            </span>
            <span className="inline-flex items-center gap-1.5">
              <span className="size-3 rounded border border-dashed border-line/60 bg-bg/40 inline-block" />
              Rest Day
            </span>
          </div>
        </div>

        {studio.habits.length === 0 ? (
          <div className="rounded-xl border border-dashed border-line bg-bg/50 p-8 text-center space-y-3">
            <p className="font-display text-xl font-bold uppercase text-ink">
              No Active Habits Yet
            </p>
            <p className="text-xs font-mono text-mute max-w-md mx-auto">
              Create your first daily, weekday, or custom habit to unlock the
              weekly check-in matrix and 90-day consistency heatmap.
            </p>
            <Button
              type="button"
              size="sm"
              onClick={() => {
                resetNewModal();
                setNewOpen(true);
              }}
              className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90"
            >
              Create First Habit
            </Button>
          </div>
        ) : (
          <div
            tabIndex={0}
            role="region"
            aria-label="Weekly habit check-in grid"
            className="overflow-x-auto focus-visible:outline-2 focus-visible:outline-gold rounded-lg"
          >
            <table className="w-full min-w-170 border-collapse text-left">
              <thead>
                <tr className="border-b border-line text-[10px] font-mono uppercase text-mute">
                  <th scope="col" className="py-2.5 pr-4 font-bold">
                    Habit &amp; Links
                  </th>
                  {studio.weekDays.map((day) => (
                    <th
                      key={day.dateKey}
                      scope="col"
                      className={cn(
                        "py-2.5 px-1.5 text-center w-14",
                        day.isToday && "text-gold",
                      )}
                    >
                      <span className="block font-bold">{day.shortLabel}</span>
                      <span className="block text-[9px] font-normal opacity-80">
                        {day.dateLabel}
                      </span>
                    </th>
                  ))}
                  <th scope="col" className="py-2.5 pl-3 text-right font-bold">
                    Streak
                  </th>
                </tr>
              </thead>
              <tbody className="divide-y divide-line/60">
                {studio.habits.map((habit) => {
                  const areaTheme = getAreaColorTheme(habit.area?.colorToken);
                  return (
                    <tr
                      key={habit.id}
                      className="hover:bg-bg/40 transition-colors"
                    >
                      <td className="py-3 pr-4 align-middle">
                        <button
                          type="button"
                          onClick={() => setSelectedHabitId(habit.id)}
                          className="group text-left cursor-pointer focus-visible:outline-2 focus-visible:outline-gold rounded"
                        >
                          <span className="block text-sm font-semibold text-ink group-hover:text-gold transition-colors">
                            {habit.name}
                          </span>
                        </button>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5">
                          <span className="text-[10px] font-mono text-mute">
                            {formatCadenceSummary(habit)}
                          </span>
                          {habit.area && (
                            <span
                              className="inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10px] font-mono"
                              style={areaTheme.badgeStyle}
                            >
                              <span
                                className="size-1.5 rounded-full"
                                style={areaTheme.dotStyle}
                                aria-hidden="true"
                              />
                              {habit.area.name}
                            </span>
                          )}
                          {habit.goal && (
                            <Badge className="border-gold/35 bg-gold/10 text-gold font-mono text-[10px]">
                              {habit.goal.title}
                            </Badge>
                          )}
                        </div>
                      </td>

                      {habit.weeklyRow.cells.map((cell) => {
                        const cellBusy =
                          togglingKey === `${habit.id}:${cell.dateKey}`;
                        const dayMeta = studio.weekDays.find(
                          (d) => d.dateKey === cell.dateKey,
                        );
                        const dayLabel = dayMeta
                          ? `${dayMeta.shortLabel} ${dayMeta.dateLabel}`
                          : cell.dateKey;
                        const ariaLabel = cell.isFuture
                          ? `${habit.name} on ${dayLabel}: future date disabled`
                          : `${habit.name} on ${dayLabel}: ${cell.completed ? "completed" : cell.scheduled ? "scheduled, incomplete" : "rest day, incomplete"}`;

                        return (
                          <td
                            key={cell.dateKey}
                            className={cn(
                              "py-2.5 px-1.5 text-center align-middle",
                              cell.isToday && "bg-gold/5",
                            )}
                          >
                            <button
                              type="button"
                              disabled={cell.isFuture || cellBusy}
                              aria-pressed={cell.completed}
                              aria-label={ariaLabel}
                              onClick={() =>
                                void handleToggleCell(
                                  habit,
                                  cell.dateKey,
                                  cell.completed,
                                  cell.isFuture,
                                )
                              }
                              className={cn(
                                "mx-auto flex size-9 items-center justify-center rounded-lg border text-xs font-mono transition-colors focus-visible:outline-2 focus-visible:outline-gold",
                                cell.isFuture
                                  ? "border-dashed border-line/40 bg-bg/25 text-mute/30 cursor-not-allowed opacity-40"
                                  : cell.completed
                                    ? "border-emerald/60 bg-emerald/20 text-emerald hover:bg-emerald/30 cursor-pointer"
                                    : cell.scheduled
                                      ? "border-line bg-bg/70 text-mute hover:border-gold/60 hover:text-ink cursor-pointer"
                                      : "border-dashed border-line/60 bg-bg/35 text-mute/50 hover:border-line cursor-pointer",
                              )}
                            >
                              {cell.completed ? (
                                <Check
                                  className="size-4 stroke-[2.5]"
                                  aria-hidden="true"
                                />
                              ) : cell.isFuture ? (
                                "·"
                              ) : cell.scheduled ? (
                                ""
                              ) : (
                                "—"
                              )}
                            </button>
                          </td>
                        );
                      })}

                      <td className="py-3 pl-3 text-right align-middle whitespace-nowrap">
                        <button
                          type="button"
                          onClick={() => setSelectedHabitId(habit.id)}
                          className={cn(
                            "inline-flex items-center gap-1 rounded-full border px-2.5 py-1 text-[11px] font-mono font-bold tabular-nums cursor-pointer transition-colors",
                            habit.streak > 0
                              ? "border-gold/45 bg-gold/10 text-gold hover:bg-gold/20"
                              : "border-line bg-bg/60 text-mute hover:text-ink",
                          )}
                        >
                          <Flame className="size-3" aria-hidden="true" />
                          {habit.streak}d
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </section>

      {/* 90-Day Consistency Heatmap */}
      <section className="rounded-xl border border-line bg-surface/85 p-4 sm:p-5 space-y-4">
        <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-3">
          <div>
            <h2 className="font-display text-lg font-bold uppercase tracking-wider text-ink">
              90-Day Consistency Heatmap
            </h2>
            <p className="text-[11px] font-mono text-mute">
              Asia/Kolkata daily completions across active habits. Gold marks
              100% completion days.
            </p>
          </div>

          <div className="flex items-center gap-1.5 text-[10px] font-mono text-mute">
            <span>Less</span>
            {([0, 1, 2, 3, 4] as const).map((lvl) => (
              <span
                key={lvl}
                className="size-3.5 rounded-[3px] border inline-block"
                style={getHeatmapCellStyle(lvl)}
                aria-hidden="true"
              />
            ))}
            <span className="text-gold">All</span>
          </div>
        </div>

        {/* Accessible hover / focus / tap readout */}
        <div
          aria-live="polite"
          className="rounded-lg border border-line/80 bg-bg/60 px-3 py-2 text-xs font-mono text-ink-soft min-h-9 flex items-center justify-between gap-2"
        >
          {inspectedCell ? (
            <>
              <span>{inspectedCell.tooltip}</span>
              <span className="text-[10px] uppercase text-gold shrink-0">
                {inspectedCell.isToday ? "Today · IST" : "IST Day"}
              </span>
            </>
          ) : (
            <span className="text-mute">
              Hover, focus, or tap any day square to inspect completed habits.
            </span>
          )}
        </div>

        <div className="overflow-x-auto pb-1">
          <div className="inline-flex items-start gap-2">
            <div
              className="grid grid-rows-7 gap-1.5 pt-0.5 text-[9px] font-mono uppercase text-mute select-none pr-1"
              aria-hidden="true"
            >
              <span className="h-3.5 leading-3.5">Mon</span>
              <span className="h-3.5 leading-3.5" />
              <span className="h-3.5 leading-3.5">Wed</span>
              <span className="h-3.5 leading-3.5" />
              <span className="h-3.5 leading-3.5">Fri</span>
              <span className="h-3.5 leading-3.5" />
              <span className="h-3.5 leading-3.5">Sun</span>
            </div>

            <div
              className="flex gap-1.5"
              role="group"
              aria-label="90-day habit heatmap"
            >
              {heatmapColumns.map((weekCol, colIdx) => (
                <div key={colIdx} className="grid grid-rows-7 gap-1.5">
                  {weekCol.map((cell, rowIdx) => {
                    if (!cell) {
                      return (
                        <span
                          key={`empty-${colIdx}-${rowIdx}`}
                          className="size-3.5 sm:size-4"
                          aria-hidden="true"
                        />
                      );
                    }
                    const isInspected = inspectedCell?.dateKey === cell.dateKey;
                    return (
                      <button
                        key={cell.dateKey}
                        type="button"
                        aria-label={cell.tooltip}
                        onMouseEnter={() => setInspectedCell(cell)}
                        onFocus={() => setInspectedCell(cell)}
                        onClick={() => setInspectedCell(cell)}
                        style={getHeatmapCellStyle(cell.intensity)}
                        className={cn(
                          "size-3.5 sm:size-4 rounded-[3px] border transition-transform hover:scale-110 focus-visible:outline-2 focus-visible:outline-gold cursor-pointer",
                          cell.isToday &&
                            "ring-1 ring-arc ring-offset-1 ring-offset-bg",
                          isInspected && "scale-110",
                        )}
                      />
                    );
                  })}
                </div>
              ))}
            </div>
          </div>
        </div>
      </section>

      {/* New Habit Modal */}
      <NativeOverlayDialog
        open={newOpen}
        onClose={() => setNewOpen(false)}
        variant="modal"
        eyebrow="HABIT STUDIO"
        title="New Habit"
      >
        <form onSubmit={handleCreateHabit} className="space-y-4">
          {createError && (
            <p
              role="alert"
              className="rounded-lg border border-danger/50 bg-danger/10 px-3 py-2 text-xs font-mono text-danger"
            >
              {createError}
            </p>
          )}

          <div className="space-y-1.5">
            <label
              htmlFor={`${newFormId}-name`}
              className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
            >
              Habit Name
            </label>
            <Input
              id={`${newFormId}-name`}
              name="name"
              placeholder="e.g. Deep Work Block, Gym, Reading"
              value={newName}
              onChange={(e) => setNewName(e.target.value)}
              maxLength={100}
              required
              autoFocus
              className="border-line bg-bg font-mono text-xs text-ink"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${newFormId}-desc`}
              className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
            >
              Description / Cue (optional)
            </label>
            <Textarea
              id={`${newFormId}-desc`}
              name="description"
              placeholder="Minimum viable daily commitment..."
              value={newDescription}
              onChange={(e) => setNewDescription(e.target.value)}
              rows={2}
              maxLength={400}
              className="border-line bg-bg font-mono text-xs text-ink"
            />
          </div>

          <fieldset className="space-y-2">
            <legend className="text-[10px] font-mono font-bold uppercase tracking-wider text-mute">
              Cadence
            </legend>
            <div className="grid grid-cols-3 gap-2">
              {HABIT_CADENCES.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={newCadence === opt}
                  onClick={() => handleNewCadenceChange(opt)}
                  className={cn(
                    "rounded-lg border px-2.5 py-2 text-xs font-mono capitalize transition-colors cursor-pointer",
                    newCadence === opt
                      ? "border-gold/60 bg-gold/15 text-gold font-bold"
                      : "border-line bg-bg/60 text-mute hover:text-ink",
                  )}
                >
                  {opt}
                </button>
              ))}
            </div>
          </fieldset>

          {newCadence === "custom" && (
            <fieldset className="space-y-2">
              <legend className="text-[10px] font-mono font-bold uppercase tracking-wider text-mute">
                Custom Days
              </legend>
              <div className="flex flex-wrap gap-1.5">
                {SHORT_WEEKDAY_KEYS.map((day) => {
                  const active = newScheduledDays.includes(day);
                  return (
                    <button
                      key={day}
                      type="button"
                      aria-pressed={active}
                      onClick={() => toggleNewCustomDay(day)}
                      className={cn(
                        "min-h-9 min-w-11 rounded-md border px-2.5 py-1 text-xs font-mono uppercase transition-colors cursor-pointer",
                        active
                          ? "border-emerald/50 bg-emerald/15 text-emerald font-bold"
                          : "border-line bg-bg/50 text-mute hover:text-ink",
                      )}
                    >
                      {WEEKDAY_SHORT_LABELS[day]}
                    </button>
                  );
                })}
              </div>
            </fieldset>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor={`${newFormId}-target`}
                className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
              >
                Target / Week
              </label>
              <Input
                id={`${newFormId}-target`}
                name="targetPerWeek"
                type="number"
                min={1}
                max={7}
                value={newTargetPerWeek}
                onChange={(e) =>
                  setNewTargetPerWeek(
                    Math.max(1, Math.min(7, Number(e.target.value) || 1)),
                  )
                }
                className="border-line bg-bg font-mono text-xs text-ink"
              />
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${newFormId}-area`}
                className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
              >
                Life Area
              </label>
              <select
                id={`${newFormId}-area`}
                name="areaId"
                value={newAreaId}
                onChange={(e) => setNewAreaId(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line px-3 text-xs font-mono text-ink focus:border-gold focus:outline-none"
              >
                <option value="">No area</option>
                {studio.areas.map((a) => (
                  <option key={a.id} value={a.id}>
                    {a.name}
                  </option>
                ))}
              </select>
            </div>

            <div className="space-y-1.5">
              <label
                htmlFor={`${newFormId}-goal`}
                className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
              >
                Linked Goal
              </label>
              <select
                id={`${newFormId}-goal`}
                name="goalId"
                value={newGoalId}
                onChange={(e) => setNewGoalId(e.target.value)}
                className="jarvis-select h-10 w-full rounded-md border border-line px-3 text-xs font-mono text-ink focus:border-gold focus:outline-none"
              >
                <option value="">No goal</option>
                {studio.goals.map((g) => (
                  <option key={g.id} value={g.id}>
                    {g.title} ({HORIZON_LABELS[g.horizon] ?? g.horizon})
                  </option>
                ))}
              </select>
            </div>
          </div>

          <div className="flex justify-end gap-2 pt-2 border-t border-line">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setNewOpen(false)}
              className="font-mono text-xs"
            >
              Cancel
            </Button>
            <Button
              type="submit"
              size="sm"
              disabled={creating}
              className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90"
            >
              {creating ? "Creating..." : "Create Habit"}
            </Button>
          </div>
        </form>
      </NativeOverlayDialog>

      {/* Slide-over Habit Drawer */}
      <HabitDetailDrawer
        habit={selectedHabit}
        areas={studio.areas}
        goals={studio.goals}
        open={Boolean(selectedHabit)}
        onClose={() => setSelectedHabitId(null)}
        onStudioUpdated={setStudio}
      />
    </div>
  );
}
