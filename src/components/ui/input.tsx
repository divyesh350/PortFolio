import type { InputHTMLAttributes } from "react";
import { cn } from "@/lib/cn";

export function Input({
  className,
  ...props
}: InputHTMLAttributes<HTMLInputElement>) {
  return (
    <input
      className={cn(
        "min-h-9.5 w-full rounded-lg border border-cd-line bg-cd-surface px-3 py-2 text-compact text-cd-text placeholder:text-cd-faint focus:border-cd-line-strong focus-visible:ring-2 focus-visible:ring-cd-text focus-visible:outline-hidden",
        className,
      )}
      {...props}
    />
  );
}
