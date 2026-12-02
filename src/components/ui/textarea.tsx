import type { TextareaHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export function Textarea({
  className,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "min-h-24 w-full rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] px-3 py-2 text-[13px] text-[var(--cd-text,#e9e9e7)] placeholder:text-[var(--cd-faint,#7d7d86)] focus:border-[var(--cd-line-strong,#2e2e33)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cd-signal,#f5a524)]",
        className,
      )}
      {...props}
    />
  );
}
