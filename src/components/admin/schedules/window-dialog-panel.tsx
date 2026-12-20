import { WEEKDAY_OPTIONS } from "./schedules-model";
import type { SchedulesWorkspace } from "./use-schedules-workspace";
export default function WindowDialogPanel({
  windowDialogRef,
  handleSaveWindow,
  editingWindowId,
  winName,
  setWinName,
  winWeekdays,
  setWinWeekdays,
  winStart,
  setWinStart,
  winEnd,
  setWinEnd,
  winRationale,
  setWinRationale,
  winVoice,
  setWinVoice,
  busyKey,
}: SchedulesWorkspace) {
  return (
    <>
      <dialog
        ref={windowDialogRef}
        className="m-auto w-full max-w-lg overscroll-contain rounded-xl border border-line bg-cd-surface p-6 text-ink backdrop:bg-black/75"
      >
        <form onSubmit={handleSaveWindow} className="space-y-4">
          <div className="flex items-center justify-between border-b border-line pb-3">
            <h3 className="font-display text-lg font-bold text-ink uppercase">
              {editingWindowId ? "Edit Routine Window" : "New Routine Window"}
            </h3>
            <button
              type="button"
              onClick={() => windowDialogRef.current?.close()}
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
              required
              value={winName}
              onChange={(e) => setWinName(e.target.value)}
              placeholder="Gym Check-In"
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <div className="space-y-1">
            <span className="block font-mono text-2xs text-mute uppercase">
              Weekdays (IST)
            </span>
            <div className="flex flex-wrap gap-1.5">
              {WEEKDAY_OPTIONS.map((d) => {
                const active = winWeekdays.includes(d.key);
                return (
                  <button
                    key={d.key}
                    type="button"
                    onClick={() =>
                      setWinWeekdays((prev) =>
                        prev.includes(d.key)
                          ? prev.length > 1
                            ? prev.filter((x) => x !== d.key)
                            : prev
                          : [...prev, d.key],
                      )
                    }
                    className={`rounded-sm border px-2.5 py-1 font-mono text-xs transition ${
                      active
                        ? "border-line-strong bg-ink/10 text-ink"
                        : "border-line bg-bg text-mute"
                    }`}
                  >
                    {d.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="grid grid-cols-2 gap-3">
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                Start Time (HH:mm IST)
              </label>
              <input
                required
                value={winStart}
                onChange={(e) => setWinStart(e.target.value)}
                pattern="^([01]?\d|2[0-3]):[0-5]\d$"
                placeholder="19:30"
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-ink outline-hidden focus:border-ink"
              />
            </div>
            <div className="space-y-1">
              <label className="block font-mono text-2xs text-mute uppercase">
                End Time (Optional)
              </label>
              <input
                value={winEnd}
                onChange={(e) => setWinEnd(e.target.value)}
                placeholder="20:30"
                className="w-full rounded-lg border border-line bg-bg px-3 py-2 font-mono text-sm text-ink outline-hidden focus:border-ink"
              />
            </div>
          </div>

          <div className="space-y-1">
            <label className="block font-mono text-2xs text-mute uppercase">
              Plain-English Rationale
            </label>
            <textarea
              required
              rows={2}
              value={winRationale}
              onChange={(e) => setWinRationale(e.target.value)}
              placeholder="Enforces evening gym consistency on Mon/Wed/Fri."
              className="w-full rounded-lg border border-line bg-bg px-3 py-2 text-sm text-ink outline-hidden focus:border-ink"
            />
          </div>

          <label className="inline-flex cursor-pointer items-center gap-2 text-xs text-ink">
            <input
              type="checkbox"
              checked={winVoice}
              onChange={(e) => setWinVoice(e.target.checked)}
              className="size-4 accent-ink"
            />
            <span>Include Telegram voice note briefing</span>
          </label>

          <div className="flex justify-end gap-2 border-t border-line pt-3">
            <button
              type="button"
              onClick={() => windowDialogRef.current?.close()}
              className="rounded-lg border border-line px-4 py-2 font-mono text-xs text-mute hover:text-ink"
            >
              Cancel
            </button>
            <button
              type="submit"
              disabled={busyKey !== null}
              className="rounded-lg bg-cd-btn-bg px-4 py-2 font-mono text-xs font-bold text-bg uppercase hover:opacity-90"
            >
              {editingWindowId ? "Save Changes" : "Create Routine"}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}
