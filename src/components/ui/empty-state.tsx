/**
 * @file empty-state.tsx
 * @description Quiet monochrome EmptyState component matching Command Deck v9 restraint.
 */

import { cn } from "@/lib/cn";

interface EmptyStateProps {
  title: string;
  description?: string;
  action?: React.ReactNode;
  icon?: React.ReactNode;
  className?: string;
}

export function EmptyState({
  title,
  description,
  action,
  icon,
  className,
}: EmptyStateProps) {
  return (
    <div
      className={cn(
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)]/40 px-6 py-8 text-center",
        className,
      )}
    >
      {icon ? (
        <div className="mb-3 flex h-9 w-9 items-center justify-center rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] text-[var(--cd-muted,#9b9ba3)]">
          {icon}
        </div>
      ) : null}
      <p className="text-[13px] font-medium text-[var(--cd-text,#e9e9e7)]">
        {title}
      </p>
      {description ? (
        <p className="mt-1 max-w-sm text-xs leading-relaxed text-[var(--cd-muted,#9b9ba3)]">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
