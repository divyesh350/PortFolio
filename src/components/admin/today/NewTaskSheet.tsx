/**
 * @file NewTaskSheet.tsx
 * @description Slide-over Sheet drawer for creating tasks from Today (`/admin`) or `n` hotkey,
 *              preserving F10 near-duplicate 409 confirmation UX cleanly.
 */

"use client";

import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { AlertTriangle } from "lucide-react";
import { ADMIN_DOMAINS_UPDATED_EVENT } from "@/components/admin/notifications/notification-center";
import { Button } from "@/components/ui/button";
import { Field } from "@/components/ui/field";
import { Input } from "@/components/ui/input";
import { Segmented } from "@/components/ui/segmented";
import { Sheet, SheetContent } from "@/components/ui/sheet";
import { Textarea } from "@/components/ui/textarea";
import { useToast } from "@/components/ui/toast";

interface NewTaskSheetProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

type TaskPriority = "low" | "medium" | "high" | "urgent";

export function NewTaskSheet({ open, onOpenChange }: NewTaskSheetProps) {
  const queryClient = useQueryClient();
  const { pushToast } = useToast();

  const [title, setTitle] = useState("");
  const [description, setDescription] = useState("");
  const [priority, setPriority] = useState<TaskPriority>("medium");
  const [dueDate, setDueDate] = useState("");
  const [projectTag, setProjectTag] = useState("personal");
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [duplicateMatch, setDuplicateMatch] = useState<{
    id: string;
    title: string;
    status: string;
  } | null>(null);

  function resetForm() {
    setTitle("");
    setDescription("");
    setPriority("medium");
    setDueDate("");
    setProjectTag("personal");
    setError(null);
    setDuplicateMatch(null);
  }

  async function submitTask(confirmDuplicate = false) {
    const cleanTitle = title.trim();
    if (!cleanTitle) {
      setError("Enter a task title.");
      return;
    }

    setSubmitting(true);
    setError(null);

    try {
      const res = await fetch("/api/admin/life-os/tasks", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          title: cleanTitle,
          description: description.trim() || undefined,
          priority,
          projectTag,
          status: "pending",
          dueDate: dueDate || undefined,
          confirmDuplicate,
        }),
      });

      const data = (await res.json().catch(() => ({}))) as {
        error?: string;
        warning?: string;
        duplicate?: { id: string; title: string; status: string };
      };

      if (
        res.status === 409 &&
        data.warning === "possible_duplicate" &&
        data.duplicate
      ) {
        setDuplicateMatch(data.duplicate);
        return;
      }

      if (!res.ok) {
        throw new Error(data.error || "Failed to create task.");
      }

      await queryClient.invalidateQueries({
        queryKey: ["admin-state-summary"],
      });
      window.dispatchEvent(
        new CustomEvent(ADMIN_DOMAINS_UPDATED_EVENT, {
          detail: { domains: ["tasks"] },
        }),
      );
      pushToast({
        title: "Task added",
        description: cleanTitle,
        tone: "ok",
      });
      resetForm();
      onOpenChange(false);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save task.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <Sheet
      open={open}
      onOpenChange={(next) => {
        if (!next) resetForm();
        onOpenChange(next);
      }}
    >
      <SheetContent
        title="New task"
        description="Adds directly to your canonical task list (`n` shortcut anywhere on Today)."
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void submitTask(false);
          }}
          className="space-y-4"
        >
          <Field label="Title" htmlFor="new-task-title" error={error}>
            <Input
              id="new-task-title"
              autoFocus
              value={title}
              onChange={(e) => {
                setTitle(e.target.value);
                setDuplicateMatch(null);
                if (error) setError(null);
              }}
              placeholder="e.g. Review system design notes"
            />
          </Field>

          <Field label="Priority">
            <Segmented
              ariaLabel="Task priority"
              value={priority}
              onValueChange={setPriority}
              options={[
                { value: "low", label: "Low" },
                { value: "medium", label: "Medium" },
                { value: "high", label: "High" },
                { value: "urgent", label: "Urgent" },
              ]}
            />
          </Field>

          <div className="grid gap-3 sm:grid-cols-2">
            <Field label="Due date" htmlFor="new-task-due" hint="Optional">
              <Input
                id="new-task-due"
                type="date"
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
              />
            </Field>

            <Field label="Area" htmlFor="new-task-tag">
              <select
                id="new-task-tag"
                value={projectTag}
                onChange={(e) => setProjectTag(e.target.value)}
                className="min-h-9.5 w-full rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] px-3 py-2 text-[13px] text-[var(--cd-text,#e9e9e7)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cd-signal,#f5a524)]"
              >
                <option value="personal">Personal</option>
                <option value="career">Career</option>
                <option value="mezudion">Mezudion</option>
                <option value="fresh-pallet">Fresh Pallet</option>
              </select>
            </Field>
          </div>

          <Field label="Notes" htmlFor="new-task-notes" hint="Optional">
            <Textarea
              id="new-task-notes"
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Context or checklist details..."
              className="min-h-20"
            />
          </Field>

          {duplicateMatch ? (
            <div className="rounded-lg border border-[var(--cd-signal,#f5a524)]/45 bg-[var(--cd-signal,#f5a524)]/10 p-3 text-xs">
              <div className="flex items-start gap-2">
                <AlertTriangle className="mt-0.5 size-4 shrink-0 text-[var(--cd-signal,#f5a524)]" />
                <div className="space-y-2">
                  <p className="text-[var(--cd-text,#e9e9e7)]">
                    An open task already looks similar:{" "}
                    <strong>{duplicateMatch.title}</strong>.
                  </p>
                  <div className="flex flex-wrap gap-2">
                    <Button
                      type="button"
                      size="sm"
                      variant="signal"
                      disabled={submitting}
                      onClick={() => void submitTask(true)}
                    >
                      Create anyway
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      variant="ghost"
                      onClick={() => setDuplicateMatch(null)}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              </div>
            </div>
          ) : null}

          <div className="flex items-center justify-end gap-2 border-t border-[var(--cd-line,#222226)] pt-4">
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
            >
              Cancel
            </Button>
            <Button type="submit" variant="primary" disabled={submitting}>
              {submitting ? "Saving..." : "Create task"}
            </Button>
          </div>
        </form>
      </SheetContent>
    </Sheet>
  );
}
