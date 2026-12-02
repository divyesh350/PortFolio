/**
 * @file ShortcutsModal.tsx
 * @description Clean keyboard shortcut reference modal opened via `?` or sidebar trigger.
 */

"use client";

import { Dialog, DialogContent } from "@/components/ui/dialog";
import { ADMIN_HOTKEYS } from "@/lib/hotkeys";

interface ShortcutsModalProps {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ShortcutsModal({ open, onOpenChange }: ShortcutsModalProps) {
  const globalKeys = ADMIN_HOTKEYS.filter((h) => h.group === "Global");
  const goToKeys = ADMIN_HOTKEYS.filter((h) => h.group === "Go to");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent
        title="Keyboard shortcuts"
        className="admin-command-deck max-w-lg border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)] text-[var(--cd-text,#e9e9e7)]"
      >
        <div className="space-y-5 text-[13px]">
          <div>
            <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--cd-faint,#7d7d86)]">
              Global
            </p>
            <div className="divide-y divide-[var(--cd-line,#222226)] rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)]/60">
              {globalKeys.map((item) => (
                <div
                  key={item.keys}
                  className="flex items-center justify-between px-3 py-2"
                >
                  <span className="text-[var(--cd-text,#e9e9e7)]">
                    {item.label}
                  </span>
                  <kbd className="rounded border border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)] px-2 py-0.5 font-mono text-[11px] text-[var(--cd-muted,#9b9ba3)]">
                    {item.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-2 font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--cd-faint,#7d7d86)]">
              Go to (press g then key)
            </p>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {goToKeys.map((item) => (
                <div
                  key={item.keys}
                  className="flex items-center justify-between rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)]/60 px-3 py-2"
                >
                  <span className="text-xs text-[var(--cd-text,#e9e9e7)]">
                    {item.label.replace(/^Go to /, "")}
                  </span>
                  <kbd className="rounded border border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)] px-1.5 py-0.5 font-mono text-[11px] text-[var(--cd-muted,#9b9ba3)]">
                    {item.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}
