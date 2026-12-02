"use client";

import {
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from "react";
import { useRouter } from "next/navigation";
import {
  AlertTriangle,
  CheckCircle2,
  Loader2,
  RefreshCw,
  Shield,
  X,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import type {
  ResetCategoryKey,
  SystemResetPreview,
  SystemResetReceipt,
} from "@/server/jarvis/system-reset-service";

const AI_BRAIN_ONLY: ResetCategoryKey[] = [
  "chat_proposals",
  "persona_rules",
  "brain_memory",
  "training_feedback",
];

const ALL_CATEGORIES: ResetCategoryKey[] = [
  "chat_proposals",
  "persona_rules",
  "brain_memory",
  "training_feedback",
  "areas_goals_projects",
  "tasks",
  "habits",
  "finance",
  "career_pipeline",
  "schedules_alerts",
  "usage_logs",
  "resumes",
];

export interface SystemResetModalProps {
  open: boolean;
  onClose: () => void;
  /** Called after a successful reset so Brain can clear local client state. */
  onResetComplete?: (receipt: SystemResetReceipt) => void;
}

function groupBy<T extends { group: string }>(items: T[]): Map<string, T[]> {
  const map = new Map<string, T[]>();
  for (const item of items) {
    const list = map.get(item.group) ?? [];
    list.push(item);
    map.set(item.group, list);
  }
  return map;
}

export function SystemResetModal({
  open,
  onClose,
  onResetComplete,
}: SystemResetModalProps) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);

  const [preview, setPreview] = useState<SystemResetPreview | null>(null);
  const [previewLoading, setPreviewLoading] = useState(false);
  const [previewError, setPreviewError] = useState<string | null>(null);
  const [selected, setSelected] = useState<Set<ResetCategoryKey>>(new Set());
  const [confirmText, setConfirmText] = useState("");
  const [submitting, setSubmitting] = useState(false);
  const [submitError, setSubmitError] = useState<string | null>(null);
  const [receipt, setReceipt] = useState<SystemResetReceipt | null>(null);

  useEffect(() => {
    onCloseRef.current = onClose;
  }, [onClose]);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;

    const handleNativeClose = () => {
      dialog.returnValue = "";
      onCloseRef.current();
    };
    dialog.addEventListener("close", handleNativeClose);

    if ("closedBy" in HTMLDialogElement.prototype) {
      return () => dialog.removeEventListener("close", handleNativeClose);
    }

    const outside = (e: PointerEvent) => {
      const r = dialog.getBoundingClientRect();
      return (
        e.clientX < r.left ||
        e.clientX > r.right ||
        e.clientY < r.top ||
        e.clientY > r.bottom
      );
    };

    let pressedOutside = false;
    const onPointerDown = (e: PointerEvent) => {
      pressedOutside = outside(e);
    };
    const onPointerUp = (e: PointerEvent) => {
      if (pressedOutside && outside(e)) dialog.close();
      pressedOutside = false;
    };
    dialog.addEventListener("pointerdown", onPointerDown);
    dialog.addEventListener("pointerup", onPointerUp);

    return () => {
      dialog.removeEventListener("close", handleNativeClose);
      dialog.removeEventListener("pointerdown", onPointerDown);
      dialog.removeEventListener("pointerup", onPointerUp);
    };
  }, []);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    if (open) {
      if (!dialog.open) dialog.showModal();
    } else if (dialog.open) dialog.close();
  }, [open]);

  const loadPreview = useCallback(async () => {
    setPreviewLoading(true);
    setPreviewError(null);
    try {
      const res = await fetch("/api/admin/system/reset");
      if (!res.ok) {
        const data = (await res.json().catch(() => null)) as {
          error?: string;
        } | null;
        throw new Error(data?.error ?? "Failed to load preview.");
      }
      const data = (await res.json()) as SystemResetPreview;
      setPreview(data);
      const initial = new Set(
        data.categories.filter((c) => c.defaultSelected).map((c) => c.key),
      );
      setSelected(initial);
      setConfirmText("");
      setReceipt(null);
      setSubmitError(null);
    } catch (err) {
      setPreviewError(
        err instanceof Error ? err.message : "Failed to load preview.",
      );
    } finally {
      setPreviewLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    void (async () => {
      await Promise.resolve();
      if (!cancelled) await loadPreview();
    })();
    return () => {
      cancelled = true;
    };
  }, [open, loadPreview]);

  const grouped = useMemo(() => {
    if (!preview) return new Map<string, SystemResetPreview["categories"]>();
    return groupBy(preview.categories);
  }, [preview]);

  const showTasksUnlinkHint =
    selected.has("areas_goals_projects") && !selected.has("tasks");
  const showHabitsUnlinkHint =
    selected.has("areas_goals_projects") && !selected.has("habits");

  const canSubmit =
    selected.size > 0 && confirmText === "RESET" && !submitting && !receipt;

  const toggleCategory = (key: ResetCategoryKey) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(key)) next.delete(key);
      else next.add(key);
      return next;
    });
  };

  const applyPreset = (keys: ResetCategoryKey[]) => {
    setSelected(new Set(keys));
    setConfirmText("");
    setSubmitError(null);
  };

  const handleReset = async () => {
    if (!canSubmit) return;
    setSubmitting(true);
    setSubmitError(null);
    try {
      const res = await fetch("/api/admin/system/reset", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          categories: [...selected],
          confirmText: "RESET",
        }),
      });
      const data = (await res.json().catch(() => null)) as
        SystemResetReceipt | { error?: string };
      if (!res.ok) {
        throw new Error(
          data && "error" in data && data.error ? data.error : "Reset failed.",
        );
      }
      const okReceipt = data as SystemResetReceipt;
      setReceipt(okReceipt);
      onResetComplete?.(okReceipt);
      router.refresh();
    } catch (err) {
      setSubmitError(err instanceof Error ? err.message : "Reset failed.");
    } finally {
      setSubmitting(false);
    }
  };

  const totalRowsDeleted = receipt
    ? Object.values(receipt.deleted).reduce((a, b) => a + b, 0)
    : 0;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, unknown>)}
      className="life-os-modal w-[min(100%,42rem)]"
    >
      <div className="flex h-full max-h-[calc(100dvh-2rem)] flex-col overflow-hidden rounded-xl border border-line bg-surface text-ink shadow-2xl">
        <div className="flex items-start justify-between gap-3 border-b border-line bg-bg/60 px-5 py-4 shrink-0">
          <div className="min-w-0">
            <p className="text-[10px] font-mono font-bold uppercase tracking-widest text-danger">
              Danger zone
            </p>
            <h1
              id={titleId}
              className="font-display text-xl font-black uppercase tracking-tight text-ink"
            >
              Selective reset
            </h1>
            <p className="mt-1 text-xs font-mono text-mute">
              Wipe chosen JARVIS data. API keys and public portfolio stay
              intact.
            </p>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label="Close reset dialog"
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-mute hover:text-ink hover:border-gold/40 transition-colors cursor-pointer"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          <Card className="border border-emerald/30 bg-emerald/5 p-4 space-y-2">
            <div className="flex items-center gap-2 text-emerald">
              <Shield className="size-4 shrink-0" aria-hidden="true" />
              <span className="text-xs font-mono font-bold uppercase tracking-wider">
                Protected — never deleted
              </span>
            </div>
            <ul className="list-disc pl-5 text-[11px] font-mono text-mute space-y-0.5">
              {(
                preview?.protectedSummary ?? [
                  "All API keys & integration secrets",
                  "Google Workspace OAuth tokens & connected email",
                  "Admin login credentials",
                  "Voice, model, salutation & orchestration settings",
                  "Public portfolio CMS",
                ]
              ).map((line) => (
                <li key={line}>{line}</li>
              ))}
            </ul>
          </Card>

          {receipt ? (
            <Card className="border border-line p-4 space-y-3">
              <div className="flex items-center gap-2 text-emerald">
                <CheckCircle2 className="size-5" aria-hidden="true" />
                <span className="font-display text-sm font-bold uppercase text-ink">
                  Reset complete
                </span>
              </div>
              <p className="text-xs font-mono text-mute">
                {totalRowsDeleted.toLocaleString()} database rows removed across{" "}
                {receipt.categories.length} categories.
                {receipt.personaReseeded ? " Persona v1 re-seeded." : ""}
                {receipt.b2Deleted > 0
                  ? ` ${receipt.b2Deleted} B2 object(s) deleted.`
                  : ""}
                {receipt.b2Failed > 0
                  ? ` ${receipt.b2Failed} B2 delete(s) failed (best-effort).`
                  : ""}
              </p>
              <ul className="text-[11px] font-mono text-mute space-y-1">
                {Object.entries(receipt.deleted).map(([key, count]) =>
                  count > 0 ? (
                    <li key={key}>
                      {key}: {count.toLocaleString()} rows
                    </li>
                  ) : null,
                )}
                {receipt.tasksUnlinked > 0 ? (
                  <li>Tasks unlinked: {receipt.tasksUnlinked}</li>
                ) : null}
                {receipt.habitsUnlinked > 0 ? (
                  <li>Habits unlinked: {receipt.habitsUnlinked}</li>
                ) : null}
              </ul>
            </Card>
          ) : (
            <>
              {previewLoading ? (
                <div className="flex items-center justify-center gap-2 py-8 text-mute font-mono text-xs">
                  <Loader2 className="size-4 animate-spin" aria-hidden="true" />
                  Loading live counts…
                </div>
              ) : previewError ? (
                <Card className="border border-danger/40 bg-danger/5 p-4 flex flex-wrap items-center justify-between gap-3">
                  <p className="text-xs font-mono text-danger">
                    {previewError}
                  </p>
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => void loadPreview()}
                    className="font-mono text-xs"
                  >
                    <RefreshCw className="size-3.5" aria-hidden="true" />
                    Retry
                  </Button>
                </Card>
              ) : preview ? (
                <>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      onClick={() =>
                        applyPreset(
                          preview.categories
                            .filter((c) => c.defaultSelected)
                            .map((c) => c.key),
                        )
                      }
                      className="font-mono text-[10px] uppercase border-line bg-bg hover:border-gold/50"
                    >
                      Start training fresh
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => applyPreset(AI_BRAIN_ONLY)}
                      className="font-mono text-[10px] uppercase border-line bg-bg hover:border-arc/50"
                    >
                      AI brain only
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => applyPreset(ALL_CATEGORIES)}
                      className="font-mono text-[10px] uppercase border-line bg-bg"
                    >
                      Select all
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      onClick={() => applyPreset([])}
                      className="font-mono text-[10px] uppercase border-line bg-bg"
                    >
                      Clear
                    </Button>
                  </div>

                  {(showTasksUnlinkHint || showHabitsUnlinkHint) && (
                    <p className="text-[11px] font-mono text-amber flex items-start gap-2">
                      <AlertTriangle
                        className="size-3.5 shrink-0 mt-0.5"
                        aria-hidden="true"
                      />
                      <span>
                        {showTasksUnlinkHint &&
                          "Tasks will be kept and unlinked from goals/projects."}
                        {showTasksUnlinkHint && showHabitsUnlinkHint ? " " : ""}
                        {showHabitsUnlinkHint &&
                          "Habits will be kept and unlinked from areas/goals."}
                      </span>
                    </p>
                  )}

                  {[...grouped.entries()].map(([groupName, items]) => (
                    <div key={groupName} className="space-y-2">
                      <h2 className="text-[10px] font-mono font-bold uppercase tracking-widest text-mute">
                        {groupName}
                      </h2>
                      <ul className="space-y-1.5">
                        {items.map((item) => {
                          const checked = selected.has(item.key);
                          return (
                            <li key={item.key}>
                              <label
                                className={cn(
                                  "flex cursor-pointer items-start gap-3 rounded-lg border px-3 py-2.5 transition-colors",
                                  checked
                                    ? "border-danger/40 bg-danger/5"
                                    : "border-line bg-bg/40 hover:border-line",
                                )}
                              >
                                <input
                                  type="checkbox"
                                  checked={checked}
                                  onChange={() => toggleCategory(item.key)}
                                  className="mt-0.5 size-4 accent-danger shrink-0"
                                />
                                <span className="min-w-0 flex-1">
                                  <span className="block text-xs font-mono text-ink">
                                    {item.label}
                                  </span>
                                  <span className="block text-[10px] font-mono text-mute">
                                    {item.count.toLocaleString()} records ·{" "}
                                    {item.tables.join(", ")}
                                  </span>
                                </span>
                              </label>
                            </li>
                          );
                        })}
                      </ul>
                    </div>
                  ))}

                  <div className="space-y-2 pt-2 border-t border-line">
                    <label
                      htmlFor="reset-confirm-input"
                      className="text-[11px] font-mono uppercase tracking-wider text-mute"
                    >
                      Type RESET to confirm
                    </label>
                    <Input
                      id="reset-confirm-input"
                      value={confirmText}
                      onChange={(e) => setConfirmText(e.target.value)}
                      placeholder="RESET"
                      autoComplete="off"
                      className="font-mono border-line bg-bg"
                    />
                  </div>

                  {submitError ? (
                    <p className="text-xs font-mono text-danger">
                      {submitError}
                    </p>
                  ) : null}
                </>
              ) : null}
            </>
          )}
        </div>

        <div className="border-t border-line bg-bg/50 px-5 py-3.5 shrink-0 flex flex-wrap justify-end gap-2">
          {receipt ? (
            <Button
              type="button"
              onClick={() => dialogRef.current?.close()}
              className="bg-gold text-bg font-mono text-xs font-bold"
            >
              Done
            </Button>
          ) : (
            <>
              <Button
                type="button"
                variant="ghost"
                onClick={() => dialogRef.current?.close()}
                className="font-mono text-xs border border-line bg-surface text-ink hover:border-gold/50"
              >
                Cancel
              </Button>
              <Button
                type="button"
                disabled={!canSubmit}
                onClick={() => void handleReset()}
                className={cn(
                  "font-mono text-xs font-bold border",
                  canSubmit
                    ? "border-danger bg-danger text-on-difference hover:bg-danger/90 shadow-[0_0_12px_var(--color-red-glow)]"
                    : "border-line bg-surface text-mute cursor-not-allowed opacity-100",
                )}
              >
                {submitting ? (
                  <>
                    <Loader2
                      className="size-3.5 animate-spin mr-1"
                      aria-hidden="true"
                    />
                    Resetting…
                  </>
                ) : (
                  "Reset selected data"
                )}
              </Button>
            </>
          )}
        </div>
      </div>
    </dialog>
  );
}
