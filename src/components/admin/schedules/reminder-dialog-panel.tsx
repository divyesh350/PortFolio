import type { SchedulesWorkspace } from "./use-schedules-workspace";
export default function ReminderDialogPanel({
  reminderDialogRef,
  handleSaveReminder,
  editingReminderId,
  remTitle,
  setRemTitle,
  remMessage,
  setRemMessage,
  remDueAt,
  setRemDueAt,
  remRecurrence,
  setRemRecurrence,
  remRationale,
  setRemRationale,
  busyKey,
}: SchedulesWorkspace) {
  return (
    <>
      <dialog
        ref={reminderDialogRef}
        className="m-auto w-full max-w-lg overscroll-contain rounded-xl border border-line bg-cd-surface p-6 text-ink backdrop:bg-black/75"
      >
        <form onSubmit={handleSaveReminder} className="space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <h3 className="font-display text-lg font-bold text-ink uppercase">
              {editingReminderId ? "Edit Reminder" : "New Scheduled Reminder"}
            </h3>
            <button
              type="button"
              onClick={() => reminderDialogRef.current?.close()}
              className="rounded-sm border border-line px-2 py-1 font-mono text-xs text-mute hover:text-ink"
            >
              Esc
            </button>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Title
            </label>
            <input
              value={remTitle}
              onChange={(e) => setRemTitle(e.target.value)}
              placeholder="Submit credit card bill"
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Message
            </label>
            <textarea
              required
              rows={2}
              value={remMessage}
              onChange={(e) => setRemMessage(e.target.value)}
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                Trigger Date & Time
              </label>
              <input
                required
                type="datetime-local"
                value={remDueAt}
                onChange={(e) => setRemDueAt(e.target.value)}
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              />
            </div>
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                Recurrence
              </label>
              <select
                value={remRecurrence}
                onChange={(e) =>
                  setRemRecurrence(
                    e.target.value as "once" | "daily" | "weekly",
                  )
                }
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-xs text-ink outline-hidden focus:border-ink"
              >
                <option value="once">Once</option>
                <option value="daily">Daily</option>
                <option value="weekly">Weekly</option>
              </select>
            </div>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Plain-English Rationale
            </label>
            <textarea
              required
              rows={2}
              value={remRationale}
              onChange={(e) => setRemRationale(e.target.value)}
              placeholder="Prevents late payment fee on monthly statement."
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => reminderDialogRef.current?.close()}
              className="rounded-lg border border-line px-4 py-2 font-mono text-xs text-mute hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey !== null}
              className="rounded-lg bg-cd-btn-bg px-4 py-2 font-mono text-xs font-bold text-bg uppercase hover:opacity-90"
            >
              {editingReminderId ? "Save Changes" : "Create Reminder"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
