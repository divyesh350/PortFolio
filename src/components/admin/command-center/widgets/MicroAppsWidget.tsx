"use client";

import type { ReactNode } from "react";
import Link from "next/link";
import {
  BookOpen,
  Brain,
  Briefcase,
  CheckSquare,
  Code2,
  MessageSquare,
  Repeat,
  Target,
  Wallet,
  type LucideIcon,
} from "lucide-react";

export function WidgetShell({
  title,
  icon: Icon,
  action,
  children,
}: {
  title: string;
  icon?: LucideIcon;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <div className="flex h-full flex-col">
      <div className="mb-3 flex items-center justify-between gap-2 border-t border-line/40 pt-1">
        <h3 className="flex items-center gap-2 font-display text-xs tracking-[0.2em] text-ink uppercase">
          {Icon ? <Icon className="size-3.5" /> : null}
          {title}
        </h3>
        {action ? (
          <div className="flex items-center gap-2">{action}</div>
        ) : null}
      </div>
      <div className="min-h-0 flex-1">{children}</div>
    </div>
  );
}

interface Tile {
  label: string;
  href: string;
  icon: LucideIcon;
}

const TENANT_TILES: Tile[] = [
  { label: "Chat", href: "/admin/chat", icon: MessageSquare },
  { label: "Brain", href: "/admin/brain", icon: Brain },
  { label: "Goals", href: "/admin/goals", icon: Target },
  { label: "Tasks", href: "/admin/workspace", icon: CheckSquare },
  { label: "Habits", href: "/admin/habits", icon: Repeat },
  { label: "Money", href: "/admin/finance", icon: Wallet },
  { label: "Career", href: "/admin/career", icon: Briefcase },
  { label: "Vault", href: "/admin/brain", icon: BookOpen },
];

const OWNER_EXTRA: Tile[] = [
  { label: "Obsidian", href: "/obsidian/", icon: BookOpen },
  { label: "CMS", href: "/admin/projects", icon: Code2 },
];

export function MicroAppsWidget({
  onOpenVaultEditor,
  includeOwnerTiles = false,
}: {
  onOpenVaultEditor?: () => void;
  includeOwnerTiles?: boolean;
}) {
  const tiles = includeOwnerTiles
    ? [...TENANT_TILES, ...OWNER_EXTRA]
    : TENANT_TILES;
  const tileClass =
    "flex flex-col items-center justify-center gap-1 rounded-sm border border-line px-2 py-3 text-center text-3xs tracking-wide text-ink uppercase hover:bg-cd-surface-2";
  return (
    <WidgetShell title="Micro Apps">
      <div className="grid grid-cols-4 gap-2">
        {tiles.map((tile) => {
          const Icon = tile.icon;
          return (
            <Link key={tile.label} href={tile.href} className={tileClass}>
              <Icon className="size-4" />
              {tile.label}
            </Link>
          );
        })}
        {onOpenVaultEditor ? (
          <button
            type="button"
            className={tileClass}
            onClick={onOpenVaultEditor}
          >
            <Code2 className="size-4" />
            Skills
          </button>
        ) : null}
      </div>
    </WidgetShell>
  );
}
