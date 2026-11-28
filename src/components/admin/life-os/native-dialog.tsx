/**
 * @file native-dialog.tsx
 * @description Reusable native `<dialog>` slide-over drawer and centered modal wrapper
 *              for Life OS surfaces. Uses `showModal()`, `closedby="any"` with Safari
 *              light-dismiss fallback, `overscroll-behavior: contain`, and `aria-labelledby`.
 *
 * @responsibilities
 * - Manage top-layer modal opening and closing cleanly via React state.
 * - Implement pointerdown/pointerup backdrop light-dismiss fallback when `closedBy` is unsupported.
 * - Provide consistent obsidian/gold Command Deck header and close button.
 *
 * @dependencies
 * - react: useEffect, useId, useRef
 * - lucide-react: X
 * - src/lib/cn.ts: cn
 *
 * @usedBy
 * - src/components/admin/life-os/goals-dashboard.tsx
 * - src/components/admin/life-os/goal-detail-drawer.tsx
 * - src/components/admin/life-os/workspace-dashboard.tsx
 * - src/components/admin/life-os/project-detail-drawer.tsx
 * - src/components/admin/life-os/task-detail-drawer.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import { useEffect, useId, useRef } from "react";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";

interface NativeOverlayDialogProps {
  open: boolean;
  onClose: () => void;
  title: string;
  eyebrow?: string;
  variant?: "drawer" | "modal";
  children: React.ReactNode;
  footer?: React.ReactNode;
  className?: string;
}

export function NativeOverlayDialog({
  open,
  onClose,
  title,
  eyebrow,
  variant = "modal",
  children,
  footer,
  className,
}: NativeOverlayDialogProps) {
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);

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
      return () => {
        dialog.removeEventListener("close", handleNativeClose);
      };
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
      if (pressedOutside && outside(e)) {
        dialog.close();
      }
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
      if (!dialog.open) {
        dialog.showModal();
      }
    } else if (dialog.open) {
      dialog.close();
    }
  }, [open]);

  const isDrawer = variant === "drawer";

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby={titleId}
      {...({ closedby: "any" } as Record<string, unknown>)}
      className={cn(isDrawer ? "life-os-drawer" : "life-os-modal", className)}
    >
      <div
        className={cn(
          "flex h-full flex-col bg-surface text-ink shadow-2xl overflow-hidden",
          isDrawer
            ? "border-l border-line"
            : "rounded-xl border border-line max-h-[calc(100dvh-2rem)]",
        )}
      >
        <div className="flex items-start justify-between gap-3 border-b border-line bg-bg/60 px-5 py-4 shrink-0">
          <div className="min-w-0">
            {eyebrow && (
              <p className="text-[10px] font-mono font-bold uppercase tracking-widest text-gold">
                {eyebrow}
              </p>
            )}
            <h1
              id={titleId}
              className="font-display text-xl sm:text-2xl font-black uppercase tracking-tight text-ink truncate"
            >
              {title}
            </h1>
          </div>
          <button
            type="button"
            onClick={() => dialogRef.current?.close()}
            aria-label={`Close ${title}`}
            className="inline-flex size-8 shrink-0 items-center justify-center rounded-lg border border-line bg-surface text-mute hover:text-ink hover:border-gold/40 transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-gold"
          >
            <X className="size-4" aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto px-5 py-4 space-y-4">
          {children}
        </div>

        {footer && (
          <div className="border-t border-line bg-bg/50 px-5 py-3.5 shrink-0">
            {footer}
          </div>
        )}
      </div>
    </dialog>
  );
}
