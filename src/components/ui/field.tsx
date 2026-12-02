/**
 * @file field.tsx
 * @description Accessible label + error wrapper for Command Deck form inputs.
 */

import { cn } from "@/lib/cn";

interface FieldProps {
  label: string;
  htmlFor?: string;
  hint?: string;
  error?: string | null;
  children: React.ReactNode;
  className?: string;
}

export function Field({
  label,
  htmlFor,
  hint,
  error,
  children,
  className,
}: FieldProps) {
  return (
    <div className={cn("space-y-1.5", className)}>
      <div className="flex items-baseline justify-between gap-2">
        <label
          htmlFor={htmlFor}
          className="block font-mono text-[11px] uppercase tracking-[0.06em] text-[var(--cd-muted,#9b9ba3)]"
        >
          {label}
        </label>
        {hint ? (
          <span className="text-[11px] text-[var(--cd-faint,#7d7d86)]">
            {hint}
          </span>
        ) : null}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-[var(--cd-bad,#f87171)]">
          {error}
        </p>
      ) : null}
    </div>
  );
}
