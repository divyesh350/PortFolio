/**
 * @file habit-detail-drawer.tsx
 * @description Right slide-over Habit Inspector drawer for `/admin/habits`.
 *              Supports editing cadence (`daily`, `weekdays`, `custom` Mon–Sun pills),
 *              weekly target, linked LifeArea, linked LifeGoal, viewing streak history,
 *              and safely deleting a habit definition.
 *
 * @responsibilities
 * - Render accessible native slide-over `<dialog>` inspector via `NativeOverlayDialog`.
 * - Edit HabitDefinition attributes (`name`, `description`, `cadence`, `scheduledDays`,
 *   `targetPerWeek`, `areaId`, `goalId`) without printing database IDs.
 * - Display current streak, weekly progress, and chronological IST completion history.
 *
 * @dependencies
 * - react: useId, useState
 * - lucide-react: CalendarCheck2, Flame, Trash2
 * - src/components/admin/life-os/native-dialog.tsx: NativeOverlayDialog
 * - src/components/admin/life-os/life-os-tokens.ts: getAreaColorTheme
 * - src/components/ui/*
 * - src/lib/ist-format.ts: formatIstDate
 * - src/server/jarvis/life-os/habit-calendar.ts: SHORT_WEEKDAY_KEYS, WEEKDAY_SHORT_LABELS
 * - src/server/jarvis/life-os/habits-service.ts: types
 *
 * @usedBy
 * - src/components/admin/life-os/habits-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useId, useState } from "react";
import { CalendarCheck2, Flame, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/cn";
import { formatIstDate } from "@/lib/ist-format";
import {
  SHORT_WEEKDAY_KEYS,
  WEEKDAY_SHORT_LABELS,
  type ShortWeekdayKey,
} from "@/server/jarvis/life-os/habit-calendar";
import type {
  HabitGoalOption,
  HabitsStudioPayload,
  HydratedStudioHabit,
} from "@/server/jarvis/life-os/habits-service";
import type { LifeAreaRecord } from "@/server/jarvis/life-os/life-os-repository";
import {
  HABIT_CADENCES,
  type HabitCadence,
} from "@/server/jarvis/life-os/life-os-schemas";
import { getAreaColorTheme, HORIZON_LABELS } from "./life-os-tokens";
import { NativeOverlayDialog } from "./native-dialog";

interface HabitDetailDrawerProps {
  habit: HydratedStudioHabit | null;
  areas: LifeAreaRecord[];
  goals: HabitGoalOption[];
  open: boolean;
  onClose: () => void;
  onStudioUpdated: (studio: HabitsStudioPayload) => void;
}

const CADENCE_LABELS: Record<HabitCadence, string> = {
  daily: "Daily (All 7 days)",
  weekdays: "Weekdays (Mon–Fri)",
  custom: "Custom Days",
};

interface HabitInspectorBodyProps {
  habit: HydratedStudioHabit;
  areas: LifeAreaRecord[];
  goals: HabitGoalOption[];
  onClose: () => void;
  onStudioUpdated: (studio: HabitsStudioPayload) => void;
}

function HabitInspectorBody({
  habit,
  areas,
  goals,
  onClose,
  onStudioUpdated,
}: HabitInspectorBodyProps) {
  const formIdPrefix = useId();
  const [name, setName] = useState(habit.name);
  const [description, setDescription] = useState(habit.description ?? "");
  const [cadence, setCadence] = useState<HabitCadence>(habit.cadence);
  const [scheduledDays, setScheduledDays] = useState<ShortWeekdayKey[]>(
    habit.scheduledDays,
  );
  const [targetPerWeek, setTargetPerWeek] = useState(habit.targetPerWeek);
  const [areaId, setAreaId] = useState(habit.areaId ?? "");
  const [goalId, setGoalId] = useState(habit.goalId ?? "");

  const [saving, setSaving] = useState(false);
  const [deleting, setDeleting] = useState(false);
  const [confirmDelete, setConfirmDelete] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  const areaTheme = getAreaColorTheme(habit.area?.colorToken);

  const handleCadenceChange = (next: HabitCadence) => {
    setCadence(next);
    if (next === "daily") {
      setScheduledDays([...SHORT_WEEKDAY_KEYS]);
      setTargetPerWeek(7);
    } else if (next === "weekdays") {
      setScheduledDays(["mon", "tue", "wed", "thu", "fri"]);
      setTargetPerWeek(5);
    } else if (scheduledDays.length === 0) {
      setScheduledDays(["mon", "wed", "fri"]);
      setTargetPerWeek(3);
    }
  };

  const toggleDay = (day: ShortWeekdayKey) => {
    setCadence("custom");
    setScheduledDays((prev) => {
      const nextSet = new Set(prev);
      if (nextSet.has(day)) {
        nextSet.delete(day);
      } else {
        nextSet.add(day);
      }
      const ordered = SHORT_WEEKDAY_KEYS.filter((k) => nextSet.has(k));
      if (ordered.length > 0) {
        setTargetPerWeek(ordered.length);
      }
      return ordered;
    });
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) {
      setError("Habit name is required.");
      return;
    }
    if (cadence === "custom" && scheduledDays.length === 0) {
      setError("Select at least one weekday for custom cadence.");
      return;
    }

    setSaving(true);
    setError(null);
    setFeedback(null);

    try {
      const res = await fetch(`/api/admin/life-os/habits/${habit.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: name.trim(),
          description: description.trim() || null,
          cadence,
          scheduledDays:
            cadence === "daily"
              ? [...SHORT_WEEKDAY_KEYS]
              : cadence === "weekdays"
                ? ["mon", "tue", "wed", "thu", "fri"]
                : scheduledDays,
          targetPerWeek,
          areaId: areaId || null,
          goalId: goalId || null,
        }),
      });
      const json = (await res.json()) as {
        error?: string;
        studio?: HabitsStudioPayload;
      };
      if (!res.ok) {
        setError(json.error || "Failed to update habit.");
        return;
      }
      if (json.studio) {
        onStudioUpdated(json.studio);
      }
      setFeedback("Habit updated.");
    } catch {
      setError("Network error while saving habit.");
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async () => {
    setDeleting(true);
    setError(null);
    try {
      const res = await fetch(`/api/admin/life-os/habits/${habit.id}`, {
        method: "DELETE",
      });
      const json = (await res.json()) as {
        error?: string;
        studio?: HabitsStudioPayload;
      };
      if (!res.ok) {
        setError(json.error || "Failed to delete habit.");
        return;
      }
      if (json.studio) {
        onStudioUpdated(json.studio);
      }
      onClose();
    } catch {
      setError("Network error while deleting habit.");
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div className="space-y-6">
      {/* Summary Strip */}
      <div className="rounded-xl border border-line bg-bg/70 p-4 flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="inline-flex size-10 items-center justify-center rounded-lg border border-gold/35 bg-gold/10 text-gold">
            <Flame className="size-5" aria-hidden="true" />
          </span>
          <div>
            <p className="font-display text-2xl font-black text-ink tabular-nums">
              {habit.streak} day{habit.streak === 1 ? "" : "s"}
            </p>
            <p className="text-[11px] font-mono text-mute">
              Current consecutive streak
            </p>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-1.5">
          {habit.area && (
            <span
              className="inline-flex items-center gap-1.5 rounded-full border px-2.5 py-0.5 text-[10px] font-mono"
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
          <Badge className="border-emerald/40 bg-emerald/10 text-emerald font-mono text-[10px] tabular-nums">
            {habit.weeklyRow.completedScheduledCount}/
            {habit.weeklyRow.scheduledCount} this week
          </Badge>
        </div>
      </div>

      {error && (
        <p
          role="alert"
          className="rounded-lg border border-danger/50 bg-danger/10 px-3 py-2 text-xs font-mono text-danger"
        >
          {error}
        </p>
      )}
      {feedback && (
        <p
          role="status"
          className="rounded-lg border border-emerald/45 bg-emerald/10 px-3 py-2 text-xs font-mono text-emerald"
        >
          {feedback}
        </p>
      )}

      {/* Edit Form */}
      <form onSubmit={handleSave} className="space-y-4">
        <div className="space-y-1.5">
          <label
            htmlFor={`${formIdPrefix}-name`}
            className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
          >
            Habit Name
          </label>
          <Input
            id={`${formIdPrefix}-name`}
            name="name"
            value={name}
            onChange={(e) => setName(e.target.value)}
            maxLength={100}
            required
            className="border-line bg-bg font-mono text-xs text-ink"
          />
        </div>

        <div className="space-y-1.5">
          <label
            htmlFor={`${formIdPrefix}-desc`}
            className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
          >
            Notes / Cue (optional)
          </label>
          <Textarea
            id={`${formIdPrefix}-desc`}
            name="description"
            value={description}
            onChange={(e) => setDescription(e.target.value)}
            rows={2}
            maxLength={400}
            className="border-line bg-bg font-mono text-xs text-ink"
          />
        </div>

        <fieldset className="space-y-2">
          <legend className="text-[10px] font-mono font-bold uppercase tracking-wider text-mute">
            Cadence
          </legend>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-2">
            {HABIT_CADENCES.map((opt) => {
              const active = cadence === opt;
              return (
                <button
                  key={opt}
                  type="button"
                  aria-pressed={active}
                  onClick={() => handleCadenceChange(opt)}
                  className={cn(
                    "rounded-lg border px-3 py-2 text-left text-xs font-mono transition-colors cursor-pointer",
                    active
                      ? "border-gold/60 bg-gold/15 text-gold font-bold"
                      : "border-line bg-bg/60 text-mute hover:text-ink",
                  )}
                >
                  {CADENCE_LABELS[opt]}
                </button>
              );
            })}
          </div>
        </fieldset>

        <fieldset className="space-y-2">
          <legend className="text-[10px] font-mono font-bold uppercase tracking-wider text-mute">
            Scheduled Days
          </legend>
          <div className="flex flex-wrap gap-1.5">
            {SHORT_WEEKDAY_KEYS.map((day) => {
              const active =
                cadence === "daily"
                  ? true
                  : cadence === "weekdays"
                    ? day !== "sat" && day !== "sun"
                    : scheduledDays.includes(day);
              return (
                <button
                  key={day}
                  type="button"
                  aria-pressed={active}
                  onClick={() => toggleDay(day)}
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

        <div className="grid grid-cols-1 sm:grid-cols-3 gap-3">
          <div className="space-y-1.5">
            <label
              htmlFor={`${formIdPrefix}-target`}
              className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
            >
              Weekly Target
            </label>
            <Input
              id={`${formIdPrefix}-target`}
              name="targetPerWeek"
              type="number"
              min={1}
              max={7}
              value={targetPerWeek}
              onChange={(e) =>
                setTargetPerWeek(
                  Math.max(1, Math.min(7, Number(e.target.value) || 1)),
                )
              }
              className="border-line bg-bg font-mono text-xs text-ink"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${formIdPrefix}-area`}
              className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
            >
              Life Area
            </label>
            <select
              id={`${formIdPrefix}-area`}
              name="areaId"
              value={areaId}
              onChange={(e) => setAreaId(e.target.value)}
              className="jarvis-select h-10 w-full rounded-md border border-line px-3 text-xs font-mono text-ink focus:border-gold focus:outline-none"
            >
              <option value="">No area</option>
              {areas.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name}
                </option>
              ))}
            </select>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor={`${formIdPrefix}-goal`}
              className="block text-[10px] font-mono font-bold uppercase tracking-wider text-mute"
            >
              Linked Goal
            </label>
            <select
              id={`${formIdPrefix}-goal`}
              name="goalId"
              value={goalId}
              onChange={(e) => setGoalId(e.target.value)}
              className="jarvis-select h-10 w-full rounded-md border border-line px-3 text-xs font-mono text-ink focus:border-gold focus:outline-none"
            >
              <option value="">No goal</option>
              {goals.map((g) => (
                <option key={g.id} value={g.id}>
                  {g.title} ({HORIZON_LABELS[g.horizon] ?? g.horizon})
                </option>
              ))}
            </select>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2 pt-2 border-t border-line">
          {!confirmDelete ? (
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => setConfirmDelete(true)}
              className="text-danger hover:text-danger hover:bg-danger/10 font-mono text-xs gap-1.5"
            >
              <Trash2 className="size-3.5" aria-hidden="true" />
              Delete Habit
            </Button>
          ) : (
            <div className="flex items-center gap-2">
              <Button
                type="button"
                size="sm"
                disabled={deleting}
                onClick={() => void handleDelete()}
                className="border-danger/60 bg-danger/20 text-danger hover:bg-danger/30 font-mono text-xs"
              >
                {deleting ? "Deleting..." : "Confirm Delete"}
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={() => setConfirmDelete(false)}
                className="font-mono text-xs"
              >
                Cancel
              </Button>
            </div>
          )}

          <Button
            type="submit"
            size="sm"
            disabled={saving}
            className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90"
          >
            {saving ? "Saving..." : "Save Habit"}
          </Button>
        </div>
      </form>

      {/* Streak & Recent Completion History */}
      <section className="space-y-2.5 border-t border-line pt-4">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2">
            <CalendarCheck2
              className="size-4 text-emerald"
              aria-hidden="true"
            />
            <h2 className="font-display text-sm font-bold uppercase tracking-wider text-ink">
              Streak History (IST)
            </h2>
          </div>
          <span className="text-[11px] font-mono text-mute">
            {habit.recentCompletedDates.length} recent logs
          </span>
        </div>

        {habit.recentCompletedDates.length === 0 ? (
          <p className="rounded-lg border border-line/60 bg-bg/50 p-3 text-xs font-mono text-mute">
            No completions recorded in the last 90 days yet. Tap any day cell in
            the weekly grid to start your streak.
          </p>
        ) : (
          <div className="flex flex-wrap gap-1.5">
            {habit.recentCompletedDates.map((dateKey) => (
              <span
                key={dateKey}
                className="rounded-md border border-emerald/35 bg-emerald/10 px-2 py-1 text-[11px] font-mono text-emerald"
              >
                {formatIstDate(`${dateKey}T12:00:00+05:30`) ?? dateKey}
              </span>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}

export function HabitDetailDrawer({
  habit,
  areas,
  goals,
  open,
  onClose,
  onStudioUpdated,
}: HabitDetailDrawerProps) {
  return (
    <NativeOverlayDialog
      open={open && Boolean(habit)}
      onClose={onClose}
      variant="drawer"
      eyebrow="HABIT STUDIO"
      title={habit?.name ?? "Habit"}
    >
      {habit && (
        <HabitInspectorBody
          key={habit.id}
          habit={habit}
          areas={areas}
          goals={goals}
          onClose={onClose}
          onStudioUpdated={onStudioUpdated}
        />
      )}
    </NativeOverlayDialog>
  );
}
