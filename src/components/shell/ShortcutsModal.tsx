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
        className="admin-command-deck max-w-lg border-cd-line-strong bg-cd-surface text-cd-text"
      >
        <div className="space-y-5 text-compact">
          <div>
            <p className="mb-2 font-mono text-2xs tracking-label text-cd-faint uppercase">
              Global
            </p>
            <div className="divide-y divide-cd-line rounded-lg border border-cd-line bg-cd-bg/60">
              {globalKeys.map((item) => (
                <div
                  key={item.keys}
                  className="flex items-center justify-between px-3 py-2"
                >
                  <span className="text-cd-text">{item.label}</span>
                  <kbd className="rounded-sm border border-cd-line-strong bg-cd-surface px-2 py-0.5 font-mono text-2xs text-cd-muted">
                    {item.keys}
                  </kbd>
                </div>
              ))}
            </div>
          </div>

          <div>
            <p className="mb-2 font-mono text-2xs tracking-label text-cd-faint uppercase">
              Go to (press g then key)
            </p>
            <div className="grid gap-1.5 sm:grid-cols-2">
              {goToKeys.map((item) => (
                <div
                  key={item.keys}
                  className="flex items-center justify-between rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2"
                >
                  <span className="text-xs text-cd-text">
                    {item.label.replace(/^Go to /, "")}
                  </span>
                  <kbd className="rounded-sm border border-cd-line-strong bg-cd-surface px-1.5 py-0.5 font-mono text-2xs text-cd-muted">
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
