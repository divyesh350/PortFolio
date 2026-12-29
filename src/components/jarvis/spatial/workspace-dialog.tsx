"use client";

import * as DialogPrimitive from "@radix-ui/react-dialog";
import { X } from "lucide-react";
import { DialogContent as LegacyDialogContent } from "@/components/ui/dialog";
import { useIsSpatial } from "./use-is-spatial";
import { cn } from "@/lib/cn";

export { Dialog, DialogClose, DialogTrigger } from "@/components/ui/dialog";

export function DialogContent({
  children,
  className,
  title,
}: {
  children: React.ReactNode;
  className?: string;
  title: string;
}) {
  const spatial = useIsSpatial();
  if (!spatial)
    return (
      <LegacyDialogContent className={className} title={title}>
        {children}
      </LegacyDialogContent>
    );
  const root =
    typeof document === "undefined"
      ? null
      : document.getElementById("jarvis-spatial-root");
  if (!root) return null;
  return (
    <DialogPrimitive.Portal container={root}>
      <DialogPrimitive.Overlay className="fixed inset-0 z-50 bg-(--jv-scrim)" />
      <DialogPrimitive.Content
        className={cn(
          "jv-d4 fixed top-1/2 left-1/2 z-50 max-h-[85dvh] w-[min(92vw,640px)] -translate-1/2 overflow-y-auto rounded-(--jv-radius-sheet) p-5 text-jv-ink sm:p-6",
          className,
        )}
      >
        <div className="mb-4 flex items-center justify-between gap-4">
          <DialogPrimitive.Title className="text-lg font-semibold tracking-tight">
            {title}
          </DialogPrimitive.Title>
          <DialogPrimitive.Close
            aria-label="Close dialog"
            className="grid size-11 shrink-0 place-items-center rounded-full text-jv-muted hover:bg-jv-well"
          >
            <X className="size-5" aria-hidden="true" />
          </DialogPrimitive.Close>
        </div>
        {children}
      </DialogPrimitive.Content>
    </DialogPrimitive.Portal>
  );
}
