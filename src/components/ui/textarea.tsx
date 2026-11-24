import type { TextareaHTMLAttributes } from "react";

import { cn } from "@/lib/cn";

export function Textarea({
  className,
  ...props
}: TextareaHTMLAttributes<HTMLTextAreaElement>) {
  return (
    <textarea
      className={cn(
        "min-h-24 w-full rounded-md border border-line bg-surface px-3 py-2 text-base text-ink placeholder:text-mute focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-gold md:text-sm",
        className,
      )}
      {...props}
    />
  );
}
