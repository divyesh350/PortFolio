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
        "inline-flex items-center rounded-lg border border-cd-line bg-cd-surface p-0.5",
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
              "cursor-pointer rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              active
                ? "bg-cd-surface-2 text-cd-text shadow-xs"
                : "text-cd-muted hover:text-cd-text",
            )}
          >
            {opt.label}
          </button>
        );
      })}
    </div>
  );
}
