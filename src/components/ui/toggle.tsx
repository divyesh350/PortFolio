/**
 * @file toggle.tsx
 * @description Custom accessible Checkbox & Toggle primitives replacing raw browser checkboxes.
 */

"use client";

import { Check } from "lucide-react";
import { cn } from "@/lib/cn";

export interface CheckboxProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  id?: string;
  className?: string;
  ariaLabel?: string;
}

export function Checkbox({
  checked,
  onCheckedChange,
  disabled = false,
  label,
  id,
  className,
  ariaLabel,
}: CheckboxProps) {
  return (
    <button
      id={id}
      type="button"
      role="checkbox"
      aria-checked={checked}
      aria-label={ariaLabel ?? label}
      disabled={disabled}
      onClick={() => onCheckedChange(!checked)}
      className={cn(
        "group inline-flex cursor-pointer items-center gap-2.5 text-left focus-visible:ring-2 focus-visible:ring-cd-text focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
        className,
      )}
    >
      <span
        className={cn(
          "flex size-4.5 shrink-0 items-center justify-center rounded-[5px] border transition-colors",
          checked
            ? "border-cd-ok bg-cd-ok text-cd-btn-ink"
            : "border-cd-line-strong bg-transparent group-hover:border-cd-muted",
        )}
      >
        {checked ? (
          <Check className="size-3 stroke-[2.6]" aria-hidden="true" />
        ) : null}
      </span>
      {label ? (
        <span
          className={cn(
            "text-compact transition-colors",
            checked ? "text-cd-faint line-through" : "text-cd-text",
          )}
        >
          {label}
        </span>
      ) : null}
    </button>
  );
}

export interface ToggleProps {
  checked: boolean;
  onCheckedChange: (checked: boolean) => void;
  disabled?: boolean;
  label?: string;
  description?: string;
  className?: string;
}

export function Toggle({
  checked,
  onCheckedChange,
  disabled = false,
  label,
  description,
  className,
}: ToggleProps) {
  return (
    <div className={cn("flex items-center justify-between gap-4", className)}>
      {label || description ? (
        <div className="min-w-0">
          {label ? (
            <p className="text-compact font-medium text-cd-text">{label}</p>
          ) : null}
          {description ? (
            <p className="text-xs text-cd-muted">{description}</p>
          ) : null}
        </div>
      ) : null}
      <button
        type="button"
        role="switch"
        aria-checked={checked}
        aria-label={label ?? "Toggle"}
        disabled={disabled}
        onClick={() => onCheckedChange(!checked)}
        className={cn(
          "relative inline-flex h-5.5 w-9.5 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:ring-2 focus-visible:ring-cd-text focus-visible:outline-hidden disabled:cursor-not-allowed disabled:opacity-50",
          checked
            ? "border-cd-text bg-cd-btn-bg"
            : "border-cd-line-strong bg-cd-surface",
        )}
      >
        <span
          className={cn(
            "block size-4 rounded-full transition-transform",
            checked
              ? "translate-x-[17px] bg-cd-btn-ink"
              : "translate-x-[2px] bg-cd-muted",
          )}
        />
      </button>
    </div>
  );
}
