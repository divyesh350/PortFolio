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
          className="block font-mono text-2xs tracking-label text-cd-muted uppercase"
        >
          {label}
        </label>
        {hint ? <span className="text-2xs text-cd-faint">{hint}</span> : null}
      </div>
      {children}
      {error ? (
        <p role="alert" className="text-xs text-cd-bad">
          {error}
        </p>
      ) : null}
    </div>
  );
}
