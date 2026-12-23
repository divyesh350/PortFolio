import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Check, Plus, Trash2 } from "lucide-react";
import { CADENCE_OPTIONS } from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function HabitsPanel({
  createHabit,
  newHabitName,
  setNewHabitName,
  newHabitDescription,
  setNewHabitDescription,
  newHabitCadence,
  setNewHabitCadence,
  newHabitTargetDays,
  setNewHabitTargetDays,
  newHabitTargetPerWeek,
  setNewHabitTargetPerWeek,
  habits,
  logHabitToday,
  updateHabit,
  deleteHabit,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        <form
          onSubmit={createHabit}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="habitName"
            name="habitName"
            aria-label="Habit name"
            value={newHabitName}
            onChange={(e) => setNewHabitName(e.target.value)}
            placeholder="New habit (e.g. Gym, Reading 30m)…"
            className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="text"
            id="habitDescription"
            name="habitDescription"
            aria-label="Description"
            value={newHabitDescription}
            onChange={(e) => setNewHabitDescription(e.target.value)}
            placeholder="Description (optional)"
            className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <select
            id="habitCadence"
            name="habitCadence"
            aria-label="Cadence"
            value={newHabitCadence}
            onChange={(e) => setNewHabitCadence(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {CADENCE_OPTIONS.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
          <label
            className="flex flex-col gap-1 text-xs text-cd-muted"
            htmlFor="habitTargetDays"
          >
            Target days
            <input
              type="number"
              min="1"
              max="30"
              id="habitTargetDays"
              name="habitTargetDays"
              value={newHabitTargetDays}
              onChange={(e) => setNewHabitTargetDays(e.target.value)}
              className="w-20 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            />
          </label>
          <label
            className="flex flex-col gap-1 text-xs text-cd-muted"
            htmlFor="habitTargetPerWeek"
          >
            Target per week
            <input
              type="number"
              min="1"
              max="7"
              id="habitTargetPerWeek"
              name="habitTargetPerWeek"
              value={newHabitTargetPerWeek}
              onChange={(e) => setNewHabitTargetPerWeek(e.target.value)}
              className="w-20 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            />
          </label>
          <Button type="submit" variant="primary" size="default">
            <Plus className="size-3.5" />
            <span>Add Habit</span>
          </Button>
        </form>

        {habits.length === 0 ? (
          <EmptyState
            title="No habits tracked yet"
            description="Define recurring daily habits for JARVIS nudges and Today pulse."
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
            {habits.map((habit) => (
              <div
                key={habit.id}
                className="flex flex-col gap-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
              >
                <div className="flex items-start justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-semibold text-cd-text">
                      {habit.name}
                    </h3>
                    {habit.description && (
                      <p className="mt-0.5 line-clamp-2 text-xs text-cd-muted">
                        {habit.description}
                      </p>
                    )}
                    <span className="font-mono text-3xs text-cd-muted uppercase">
                      {habit.cadence} · {habit.targetPerWeek}/wk ·{" "}
                      {habit.targetDays}d target
                    </span>
                  </div>
                  <Badge dot tone={habit.isActive ? "ok" : "default"}>
                    {habit.isActive ? "Active" : "Paused"}
                  </Badge>
                </div>
                <div className="flex gap-2">
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => logHabitToday(habit.id, habit.name)}
                  >
                    <Check className="size-3.5" />
                    <span>Check in</span>
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      updateHabit(habit, "isActive", !habit.isActive)
                    }
                  >
                    {habit.isActive ? "Pause" : "Resume"}
                  </Button>
                  <ConfirmDialog
                    title="Delete habit"
                    description={`Delete "${habit.name}" permanently?`}
                    onConfirm={() => deleteHabit(habit.id)}
                    trigger={
                      <Button variant="ghost" size="sm">
                        <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                      </Button>
                    }
                  />
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </>
  );
}
