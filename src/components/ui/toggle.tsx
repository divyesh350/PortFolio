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
        "inline-flex items-center gap-2.5 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cd-signal,#f5a524)] disabled:cursor-not-allowed disabled:opacity-50 cursor-pointer group",
        className,
      )}
    >
      <span
        className={cn(
          "flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-[5px] border transition-colors",
          checked
            ? "border-[var(--cd-ok,#4ade80)] bg-[var(--cd-ok,#4ade80)] text-[#0b0b0c]"
            : "border-[var(--cd-line-strong,#2e2e33)] bg-transparent group-hover:border-[var(--cd-muted,#9b9ba3)]",
        )}
      >
        {checked ? (
          <Check className="h-3 w-3 stroke-[2.6]" aria-hidden="true" />
        ) : null}
      </span>
      {label ? (
        <span
          className={cn(
            "text-[13px] transition-colors",
            checked
              ? "text-[var(--cd-faint,#7d7d86)] line-through"
              : "text-[var(--cd-text,#e9e9e7)]",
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
            <p className="text-[13px] font-medium text-[var(--cd-text,#e9e9e7)]">
              {label}
            </p>
          ) : null}
          {description ? (
            <p className="text-xs text-[var(--cd-muted,#9b9ba3)]">
              {description}
            </p>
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
          "relative inline-flex h-5.5 w-9.5 shrink-0 cursor-pointer items-center rounded-full border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--cd-signal,#f5a524)] disabled:cursor-not-allowed disabled:opacity-50",
          checked
            ? "border-[var(--cd-text,#e9e9e7)] bg-[var(--cd-btn-bg,#ececea)]"
            : "border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)]",
        )}
      >
        <span
          className={cn(
            "block h-4 w-4 rounded-full transition-transform",
            checked
              ? "translate-x-[17px] bg-[var(--cd-btn-ink,#0b0b0c)]"
              : "translate-x-[2px] bg-[var(--cd-muted,#9b9ba3)]",
          )}
        />
      </button>
    </div>
  );
}
