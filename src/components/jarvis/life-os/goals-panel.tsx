import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { ProgressLine } from "@/components/ui/progress-line";
import { Plus, Trash2 } from "lucide-react";
import {
  GOAL_TYPE_OPTIONS,
  HORIZON_OPTIONS,
  KIND_OPTIONS,
} from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function GoalsPanel({
  createGoal,
  newGoalTitle,
  setNewGoalTitle,
  newGoalTarget,
  setNewGoalTarget,
  newGoalUnit,
  setNewGoalUnit,
  newGoalKind,
  setNewGoalKind,
  newGoalHorizon,
  setNewGoalHorizon,
  newGoalType,
  setNewGoalType,
  newGoalArea,
  setNewGoalArea,
  areas,
  goals,
  stepGoalProgress,
  updateGoal,
  deleteGoal,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        <form
          onSubmit={createGoal}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="goalTitle"
            name="goalTitle"
            value={newGoalTitle}
            onChange={(e) => setNewGoalTitle(e.target.value)}
            placeholder="New goal title…"
            className="min-w-[200px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="number"
            min="1"
            id="goalTarget"
            name="goalTarget"
            value={newGoalTarget}
            onChange={(e) => setNewGoalTarget(e.target.value)}
            className="w-20 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            aria-label="Target"
          />
          <input
            type="text"
            id="goalUnit"
            name="goalUnit"
            value={newGoalUnit}
            onChange={(e) => setNewGoalUnit(e.target.value)}
            placeholder="Unit (e.g. km, hrs)"
            className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <select
            id="goalKind"
            name="goalKind"
            value={newGoalKind}
            onChange={(e) => setNewGoalKind(e.target.value)}
            className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {KIND_OPTIONS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <select
            id="goalHorizon"
            name="goalHorizon"
            value={newGoalHorizon}
            onChange={(e) => setNewGoalHorizon(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {HORIZON_OPTIONS.map((h) => (
              <option key={h} value={h}>
                {h}
              </option>
            ))}
          </select>
          <select
            id="goalType"
            name="goalType"
            value={newGoalType}
            onChange={(e) => setNewGoalType(e.target.value)}
            className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {GOAL_TYPE_OPTIONS.map((t) => (
              <option key={t} value={t}>
                {t}
              </option>
            ))}
          </select>
          <select
            id="goalArea"
            name="goalArea"
            value={newGoalArea}
            onChange={(e) => setNewGoalArea(e.target.value)}
            className="w-32 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            <option value="">None</option>
            {areas.map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="default">
            <Plus className="size-3.5" />
            <span>Add Goal</span>
          </Button>
        </form>

        {goals.length === 0 ? (
          <EmptyState
            title="No goals yet"
            description="Track numeric or milestone goals across short, mid, and long horizons."
          />
        ) : (
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {goals.map((goal) => {
              const pct =
                typeof goal.progressPct === "number"
                  ? Math.min(100, Math.max(0, goal.progressPct))
                  : goal.target && goal.current !== null
                    ? Math.min(
                        100,
                        Math.round((goal.current / goal.target) * 100),
                      )
                    : 0;
              return (
                <div
                  key={goal.id}
                  className="space-y-3 rounded-xl border border-cd-line bg-cd-surface/85 p-4 backdrop-blur-md"
                >
                  <div className="flex items-start justify-between gap-2">
                    <div>
                      <span className="font-mono text-3xs text-cd-muted uppercase">
                        {goal.kind} · {goal.horizon}
                      </span>
                      <h3 className="mt-0.5 text-sm font-semibold text-cd-text">
                        {goal.title}
                      </h3>
                      {goal.unit && (
                        <span className="font-mono text-3xs text-cd-muted">
                          Unit: {goal.unit}
                        </span>
                      )}
                    </div>
                    <Badge
                      dot
                      tone={goal.status === "completed" ? "ok" : "signal"}
                    >
                      {goal.status}
                    </Badge>
                  </div>
                  <div className="space-y-1.5">
                    <div className="flex items-center justify-between font-mono text-3xs text-cd-muted">
                      <span>Progress</span>
                      <span>
                        {goal.current ?? 0}/{goal.target ?? "—"} ({pct}%)
                      </span>
                    </div>
                    <ProgressLine value={pct} />
                  </div>
                  <div className="flex gap-2">
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => stepGoalProgress(goal)}
                    >
                      +1 Progress
                    </Button>
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() =>
                        updateGoal(
                          goal,
                          "status",
                          goal.status === "completed" ? "active" : "completed",
                        )
                      }
                    >
                      {goal.status === "completed" ? "Reopen" : "Complete"}
                    </Button>
                    <ConfirmDialog
                      title="Delete goal"
                      description={`Delete "${goal.title}" permanently?`}
                      onConfirm={() => deleteGoal(goal.id)}
                      trigger={
                        <Button variant="ghost" size="sm">
                          <Trash2 className="size-3.5 text-cd-muted hover:text-cd-bad" />
                        </Button>
                      }
                    />
                  </div>
                </div>
              );
            })}
          </div>
        )}
      </div>
    </>
  );
}
