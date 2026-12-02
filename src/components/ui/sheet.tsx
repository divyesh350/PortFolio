/**
 * @file sheet.tsx
 * @description Accessible right slide-over Sheet drawer built on Radix Dialog (`<= 460px`).
 */

"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { cn } from "@/lib/cn";

export const Sheet = DialogPrimitive.Root;
export const SheetTrigger = DialogPrimitive.Trigger;
export const SheetClose = DialogPrimitive.Close;

export function SheetContent({
  children,
  title,
  description,
  className,
}: {
  children: React.ReactNode;
  title: string;
  description?: string;
  className?: string;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-[70] bg-black/70 backdrop-blur-[2px]" />
      <DialogPrimitive.Content
        className={cn(
          "admin-command-deck fixed inset-y-0 right-0 z-[75] flex w-full max-w-[460px] flex-col border-l border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] text-[var(--cd-text,#e9e9e7)] shadow-2xl focus:outline-none",
          className,
        )}
      >
        <div className="flex items-start justify-between gap-4 border-b border-[var(--cd-line,#222226)] px-5 py-4">
          <div className="min-w-0">
            <DialogPrimitive.Title className="text-[15px] font-semibold tracking-tight text-[var(--cd-text,#e9e9e7)]">
              {title}
            </DialogPrimitive.Title>
            {description ? (
              <DialogPrimitive.Description className="mt-1 text-xs text-[var(--cd-muted,#9b9ba3)]">
                {description}
              </DialogPrimitive.Description>
            ) : null}
          </div>
          <DialogPrimitive.Close
            aria-label="Close drawer"
            className="rounded-md p-1 text-[var(--cd-muted,#9b9ba3)] transition-colors hover:bg-[var(--cd-surface-2,#17171b)] hover:text-[var(--cd-text,#e9e9e7)] cursor-pointer"
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        </div>
        <div className="flex-1 overflow-y-auto px-5 py-4">{children}</div>
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
