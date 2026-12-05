"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";

import { cn } from "@/lib/cn";

export const Dialog = DialogPrimitive.Root;
export const DialogTrigger = DialogPrimitive.Trigger;
export const DialogClose = DialogPrimitive.Close;

export function DialogContent({
  children,
  className,
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title: string;
}) {
  return (
    <DialogPrimitive.Portal>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-black/75 backdrop-blur-[2px]" />
      <DialogPrimitive.Content
        className={cn(
          "admin-command-deck fixed top-1/2 left-1/2 z-50 w-[min(92vw,640px)] -translate-1/2 rounded-xl border border-cd-line-strong bg-cd-surface p-6 text-cd-text shadow-2xl focus:outline-hidden",
          className,
        )}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <DialogPrimitive.Title className="text-subhead font-semibold tracking-tight text-cd-text">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Close
            aria-label="Close dialog"
            className="cursor-pointer rounded-md p-1 text-cd-muted hover:bg-cd-surface-2 hover:text-cd-text"
          >
            <X className="size-4" />
          </DialogPrimitive.Close>
        </div>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
