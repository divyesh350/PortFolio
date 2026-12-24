import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { Plus, Trash2 } from "lucide-react";
import { SCHEDULE_KIND_OPTIONS, WEEKDAY_OPTIONS } from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function SchedulesPanel({
  createSchedule,
  newScheduleName,
  setNewScheduleName,
  newScheduleKind,
  setNewScheduleKind,
  newScheduleWeekdays,
  setNewScheduleWeekdays,
  newScheduleStartTime,
  setNewScheduleStartTime,
  newScheduleVoiceBriefing,
  setNewScheduleVoiceBriefing,
  newScheduleSkill,
  setNewScheduleSkill,
  schedules,
  updateSchedule,
  runSchedule,
  deleteSchedule,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        <form
          onSubmit={createSchedule}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="scheduleName"
            name="scheduleName"
            value={newScheduleName}
            onChange={(e) => setNewScheduleName(e.target.value)}
            placeholder="Schedule name…"
            className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <select
            id="scheduleKind"
            name="scheduleKind"
            value={newScheduleKind}
            onChange={(e) => setNewScheduleKind(e.target.value)}
            className="w-28 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {SCHEDULE_KIND_OPTIONS.map((k) => (
              <option key={k} value={k}>
                {k}
              </option>
            ))}
          </select>
          <div className="flex flex-wrap gap-1">
            {WEEKDAY_OPTIONS.map((day) => (
              <label
                key={day}
                className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-cd-line bg-cd-surface px-2 py-1 text-xs"
              >
                <input
                  type="checkbox"
                  id={`scheduleWeekday-${day}`}
                  name="scheduleWeekdays"
                  checked={newScheduleWeekdays.includes(day)}
                  onChange={(e) =>
                    e.target.checked
                      ? setNewScheduleWeekdays([...newScheduleWeekdays, day])
                      : setNewScheduleWeekdays(
                          newScheduleWeekdays.filter((d) => d !== day),
                        )
                  }
                  className="size-3.5"
                />
                <span className="font-mono">{day.slice(0, 3)}</span>
              </label>
            ))}
          </div>
          <input
            type="time"
            id="scheduleStartTime"
            name="scheduleStartTime"
            value={newScheduleStartTime}
            onChange={(e) => setNewScheduleStartTime(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          />
          <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-sm border border-cd-line bg-cd-surface px-2 py-1 text-xs">
            <input
              type="checkbox"
              id="scheduleVoiceBriefing"
              name="scheduleVoiceBriefing"
              checked={newScheduleVoiceBriefing}
              onChange={(e) => setNewScheduleVoiceBriefing(e.target.checked)}
              className="size-3.5"
            />
            <span className="font-mono">Voice</span>
          </label>
          <input
            type="text"
            id="scheduleSkill"
            name="scheduleSkill"
            value={newScheduleSkill}
            onChange={(e) => setNewScheduleSkill(e.target.value)}
            placeholder="Skill slug (optional)"
            className="w-36 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <Button type="submit" variant="primary" size="default">
            <Plus className="size-3.5" />
            <span>Add Schedule</span>
          </Button>
        </form>

        {schedules.length === 0 ? (
          <EmptyState
            title="No schedules"
            description="Create scheduled briefings, skill runs, or reviews."
          />
        ) : (
          <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {schedules.map((s) => (
              <div
                key={s.id}
                className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-cd-text">
                    {s.name}
                  </span>
                  <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                    <span>{s.kind}</span>
                    <span>{s.weekdays.join(", ")}</span>
                    <span>
                      {s.startTime}
                      {s.endTime ? `–${s.endTime}` : ""}
                    </span>
                    {s.skillSlug && <span>Skill: {s.skillSlug}</span>}
                    {s.voiceBriefing && (
                      <Badge dot tone="signal">
                        Voice
                      </Badge>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    dot
                    tone={
                      s.isPaused ? "default" : s.isActive ? "ok" : "default"
                    }
                  >
                    {s.isPaused ? "Paused" : s.isActive ? "Active" : "Inactive"}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => updateSchedule(s, "isPaused", !s.isPaused)}
                  >
                    {s.isPaused ? "Resume" : "Pause"}
                  </Button>
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => runSchedule(s)}
                  >
                    Run Now
                  </Button>
                  <ConfirmDialog
                    title="Delete schedule"
                    description={`Delete "${s.name}" permanently?`}
                    onConfirm={() => deleteSchedule(s.id)}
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
