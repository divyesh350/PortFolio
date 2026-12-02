/**
 * @file segmented.tsx
 * @description Compact segmented control matching Command Deck v9 quiet pill selectors.
 */

"use client";

import { cn } from "@/lib/cn";

export interface SegmentedOption<T extends string = string> {
  value: T;
  label: string;
}

interface SegmentedProps<T extends string = string> {
  options: ReadonlyArray<SegmentedOption<T>>;
  value: T;
  onValueChange: (value: T) => void;
  ariaLabel?: string;
  className?: string;
}

export function Segmented<T extends string = string>({
  options,
  value,
  onValueChange,
  ariaLabel = "Options",
  className,
}: SegmentedProps<T>) {
  return (
    <div
      role="radiogroup"
      aria-label={ariaLabel}
      className={cn(
        "inline-flex items-center rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] p-0.5",
        className,
      )}
    >
      {options.map((opt) => {
        const active = opt.value === value;
        return (
          <button
            key={opt.value}
            type="button"
            role="radio"
            aria-checked={active}
            onClick={() => onValueChange(opt.value)}
            className={cn(
              "rounded-md px-2.5 py-1 text-xs font-medium transition-colors cursor-pointer",
              active
                ? "bg-[var(--cd-surface-2,#17171b)] text-[var(--cd-text,#e9e9e7)] shadow-xs"
                : "text-[var(--cd-muted,#9b9ba3)] hover:text-[var(--cd-text,#e9e9e7)]",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
