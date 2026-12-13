"use client";

import type { ReactNode } from "react";
import Link from "next/link";

export function WidgetShell({
  title,
  children,
}: {
  title: string;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col">
      <h3 className="mb-3 font-display text-xs tracking-[0.2em] text-ink uppercase">
        {title}
      </h3>
      <div className="min-h-0 flex-1 overflow-auto">{children}</div>
    </div>
  );
}

const ROUTES = [
  { label: "Chat", href: "/admin/chat" },
  { label: "Brain", href: "/admin/brain" },
  { label: "Goals", href: "/admin/goals" },
  { label: "Workspace", href: "/admin/workspace" },
  { label: "Habits", href: "/admin/habits" },
  { label: "Finance", href: "/admin/finance" },
  { label: "Career", href: "/admin/career" },
  { label: "Schedules", href: "/admin/schedules" },
];

export function MicroAppsWidget({
  onOpenVaultEditor,
}: {
  onOpenVaultEditor?: () => void;
}) {
  return (
    <WidgetShell title="Micro Apps">
      <div className="grid grid-cols-2 gap-2">
        {onOpenVaultEditor ? (
          <button
            type="button"
            className="rounded-sm border border-line px-3 py-2 text-center text-xs tracking-wide text-ink uppercase hover:bg-cd-surface-2"
            onClick={onOpenVaultEditor}
          >
            Vault editor
          </button>
        ) : null}
        {ROUTES.map((route) => (
          <Link
            key={route.href}
            href={route.href}
            className="rounded-sm border border-line px-3 py-2 text-center text-xs tracking-wide text-ink uppercase hover:bg-cd-surface-2"
          >
            {route.label}
          </Link>
        ))}
      </div>
    </WidgetShell>
  );
}
