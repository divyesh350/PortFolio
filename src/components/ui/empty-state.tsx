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
        "flex flex-col items-center justify-center rounded-xl border border-dashed border-cd-line-strong bg-cd-surface/40 px-6 py-8 text-center",
        className,
      )}
    >
      {icon ? (
        <div className="mb-3 flex size-9 items-center justify-center rounded-lg border border-cd-line bg-cd-surface text-cd-muted">
          {icon}
        </div>
      ) : null}
      <p className="text-compact font-medium text-cd-text">{title}</p>
      {description ? (
        <p className="mt-1 max-w-sm text-xs/relaxed text-cd-muted">
          {description}
        </p>
      ) : null}
      {action ? <div className="mt-4">{action}</div> : null}
    </div>
  );
}
