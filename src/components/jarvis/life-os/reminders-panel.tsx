import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { EmptyState } from "@/components/ui/empty-state";
import { formatIstDate } from "@/lib/ist-format";
import { Plus, Trash2 } from "lucide-react";
import { REMINDER_RECURRENCE_OPTIONS } from "./life-os-model";
import type { LifeOsWorkspace } from "./use-life-os-workspace";
export default function RemindersPanel({
  createReminder,
  newReminderTitle,
  setNewReminderTitle,
  newReminderMessage,
  setNewReminderMessage,
  newReminderDueAt,
  setNewReminderDueAt,
  newReminderRecurrence,
  setNewReminderRecurrence,
  reminders,
  tasks,
  updateReminder,
  deleteReminder,
}: LifeOsWorkspace) {
  return (
    <>
      <div className="space-y-4">
        <form
          onSubmit={createReminder}
          className="flex flex-wrap gap-2 rounded-xl border border-cd-line bg-cd-surface/85 p-3 backdrop-blur-md"
        >
          <input
            type="text"
            id="reminderTitle"
            name="reminderTitle"
            value={newReminderTitle}
            onChange={(e) => setNewReminderTitle(e.target.value)}
            placeholder="Reminder title…"
            className="min-w-[180px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="text"
            id="reminderMessage"
            name="reminderMessage"
            value={newReminderMessage}
            onChange={(e) => setNewReminderMessage(e.target.value)}
            placeholder="Message (optional)"
            className="min-w-[150px] flex-1 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none placeholder:text-cd-faint focus:border-cd-text"
          />
          <input
            type="datetime-local"
            id="reminderDueAt"
            name="reminderDueAt"
            value={newReminderDueAt}
            onChange={(e) => setNewReminderDueAt(e.target.value)}
            className="w-40 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          />
          <select
            id="reminderRecurrence"
            name="reminderRecurrence"
            value={newReminderRecurrence}
            onChange={(e) => setNewReminderRecurrence(e.target.value)}
            className="w-24 rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
          >
            {REMINDER_RECURRENCE_OPTIONS.map((r) => (
              <option key={r} value={r}>
                {r}
              </option>
            ))}
          </select>
          <Button type="submit" variant="primary" size="default">
            <Plus className="size-3.5" />
            <span>Add Reminder</span>
          </Button>
        </form>

        {reminders.length === 0 ? (
          <EmptyState
            title="No reminders"
            description="Create reminders for tasks, habits, or custom events."
          />
        ) : (
          <div className="divide-y divide-cd-line overflow-hidden rounded-xl border border-cd-line bg-cd-surface/85 backdrop-blur-md">
            {reminders.map((r) => (
              <div
                key={r.id}
                className="flex flex-col gap-3 px-4 py-3 sm:flex-row sm:items-center sm:justify-between"
              >
                <div className="flex flex-col gap-1">
                  <span className="text-sm font-medium text-cd-text">
                    {r.title}
                  </span>
                  {r.message && (
                    <p className="line-clamp-1 text-xs text-cd-muted">
                      {r.message}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 font-mono text-3xs text-cd-muted">
                    <span>Due: {formatIstDate(r.dueAt) ?? r.dueAt}</span>
                    <span>{r.recurrence}</span>
                    {r.relatedTaskId && (
                      <span>
                        Task:{" "}
                        {tasks.find((t) => t.id === r.relatedTaskId)?.title}
                      </span>
                    )}
                    {r.relatedHabitName && (
                      <span>Habit: {r.relatedHabitName}</span>
                    )}
                  </div>
                </div>
                <div className="flex items-center gap-2">
                  <Badge
                    dot
                    tone={
                      r.isCompleted ? "ok" : r.isPaused ? "default" : "signal"
                    }
                  >
                    {r.isCompleted ? "Done" : r.isPaused ? "Paused" : "Pending"}
                  </Badge>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() =>
                      updateReminder(r, "isCompleted", !r.isCompleted)
                    }
                  >
                    {r.isCompleted ? "Undo" : "Complete"}
                  </Button>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => updateReminder(r, "isPaused", !r.isPaused)}
                  >
                    {r.isPaused ? "Resume" : "Pause"}
                  </Button>
                  <ConfirmDialog
                    title="Delete reminder"
                    description={`Delete "${r.title}" permanently?`}
                    onConfirm={() => deleteReminder(r.id)}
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
