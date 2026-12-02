/**
 * @file Sidebar.tsx
 * @description Command Deck v9 `232px` desktop left sidebar with Command/Workspace/System
 *              navigation groups, `⌘K` search trigger, StatusChip footer, notification bell,
 *              keyboard shortcut trigger, and collapsible narrow-screen drawer (no bottom-tab bar).
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  Brain,
  Briefcase,
  CalendarDays,
  CheckSquare,
  Clock,
  FileText,
  Flame,
  FolderKanban,
  Keyboard,
  LogOut,
  Menu,
  MessageSquare,
  Plug,
  Search,
  Sliders,
  Target,
  Wallet,
  X,
} from "lucide-react";
import {
  ADMIN_NAV_GROUPS,
  resolveActiveAdminNavHref,
  type AdminNavLink,
} from "@/components/admin/admin-nav";
import { NotificationBellButton } from "@/components/admin/notifications/notification-center";
import { StatusChip } from "@/components/shell/StatusChip";
import { cn } from "@/lib/cn";
import { logoutAction } from "@/server/actions/auth.actions";

interface SidebarProps {
  userNameSlot: React.ReactNode;
  onOpenCommandPalette: () => void;
  onOpenShortcuts: () => void;
}

function renderNavIcon(iconName: AdminNavLink["iconName"]) {
  const cls = "size-3.5 shrink-0";
  switch (iconName) {
    case "today":
      return <CalendarDays className={cls} aria-hidden="true" />;
    case "chat":
      return <MessageSquare className={cls} aria-hidden="true" />;
    case "goals":
      return <Target className={cls} aria-hidden="true" />;
    case "tasks":
      return <CheckSquare className={cls} aria-hidden="true" />;
    case "habits":
      return <Flame className={cls} aria-hidden="true" />;
    case "money":
      return <Wallet className={cls} aria-hidden="true" />;
    case "career":
      return <Briefcase className={cls} aria-hidden="true" />;
    case "brain":
      return <Brain className={cls} aria-hidden="true" />;
    case "automations":
      return <Clock className={cls} aria-hidden="true" />;
    case "resume":
      return <FileText className={cls} aria-hidden="true" />;
    case "content":
      return <FolderKanban className={cls} aria-hidden="true" />;
    case "connections":
      return <Plug className={cls} aria-hidden="true" />;
    case "preferences":
      return <Sliders className={cls} aria-hidden="true" />;
    default:
      return <CalendarDays className={cls} aria-hidden="true" />;
  }
}

export function Sidebar({
  userNameSlot,
  onOpenCommandPalette,
  onOpenShortcuts,
}: SidebarProps) {
  const pathname = usePathname();
  const activeHref = resolveActiveAdminNavHref(pathname);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  const navBody = (onLinkClick?: () => void) => (
    <div className="flex h-full flex-col">
      {/* Brand + Command Palette Trigger */}
      <div className="space-y-3 border-b border-[var(--cd-line,#222226)] px-3.5 py-3.5">
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/admin"
            onClick={onLinkClick}
            className="flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-none"
          >
            <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md border border-[var(--cd-line-strong,#2e2e33)] bg-[var(--cd-surface,#111113)] font-mono text-[11px] font-semibold text-[var(--cd-text,#e9e9e7)]">
              J
            </span>
            <span className="truncate text-[13px] font-semibold tracking-tight text-[var(--cd-text,#e9e9e7)]">
              JARVIS Deck
            </span>
          </Link>
          <NotificationBellButton compact />
        </div>

        <button
          type="button"
          onClick={() => {
            onLinkClick?.();
            onOpenCommandPalette();
          }}
          className="flex w-full items-center justify-between gap-2 rounded-lg border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] px-2.5 py-1.5 text-left text-xs text-[var(--cd-faint,#7d7d86)] transition-colors hover:border-[var(--cd-line-strong,#2e2e33)] hover:text-[var(--cd-muted,#9b9ba3)] cursor-pointer"
        >
          <span className="flex items-center gap-2">
            <Search className="size-3.5" aria-hidden="true" />
            <span>Search or run...</span>
          </span>
          <kbd className="rounded border border-[var(--cd-line-strong,#2e2e33)] px-1.5 py-0.5 font-mono text-[10px]">
            ⌘K
          </kbd>
        </button>
      </div>

      {/* Navigation Groups */}
      <nav
        aria-label="Command Deck navigation"
        className="flex-1 space-y-5 overflow-y-auto px-2.5 py-4"
      >
        {ADMIN_NAV_GROUPS.map((group) => (
          <div key={group.label}>
            {group.label !== "Command" ? (
              <p className="mb-1.5 px-2 font-mono text-[10px] uppercase tracking-[0.08em] text-[var(--cd-faint,#7d7d86)]">
                {group.label}
              </p>
            ) : null}
            <ul className="space-y-0.5">
              {group.links.map((item) => {
                const isActive =
                  activeHref === item.href ||
                  (item.href === "/admin/chat" &&
                    activeHref === "/admin/jarvis") ||
                  (item.href === "/admin/projects" &&
                    (activeHref === "/admin/experience" ||
                      activeHref === "/admin/skills"));

                return (
                  <li key={item.href}>
                    <Link
                      href={item.href}
                      onClick={onLinkClick}
                      className={cn(
                        "group flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-[13px] transition-colors",
                        isActive
                          ? "bg-[var(--cd-surface-2,#17171b)] font-medium text-[var(--cd-text,#e9e9e7)]"
                          : "text-[var(--cd-muted,#9b9ba3)] hover:bg-[var(--cd-surface,#111113)] hover:text-[var(--cd-text,#e9e9e7)]",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={cn(
                            "transition-colors",
                            isActive
                              ? "text-[var(--cd-text,#e9e9e7)]"
                              : "text-[var(--cd-faint,#7d7d86)] group-hover:text-[var(--cd-muted,#9b9ba3)]",
                          )}
                        >
                          {renderNavIcon(item.iconName)}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.shortcut ? (
                        <kbd className="hidden font-mono text-[10px] text-[var(--cd-faint,#7d7d86)] opacity-0 transition-opacity group-hover:opacity-100 lg:inline">
                          {item.shortcut}
                        </kbd>
                      ) : null}
                    </Link>
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>

      {/* Footer: Status + Operator Identity + Shortcuts + Sign Out */}
      <div className="space-y-2.5 border-t border-[var(--cd-line,#222226)] px-3 py-3">
        <StatusChip onNavigate={onLinkClick} />

        <div className="flex items-center justify-between gap-2 px-1 pt-0.5 text-xs text-[var(--cd-muted,#9b9ba3)]">
          <div className="min-w-0">
            <p className="truncate text-[12px] font-medium text-[var(--cd-text,#e9e9e7)]">
              {userNameSlot}
            </p>
            <Link
              href="/"
              className="text-[11px] text-[var(--cd-faint,#7d7d86)] hover:text-[var(--cd-muted,#9b9ba3)]"
            >
              View portfolio
            </Link>
          </div>

          <div className="flex items-center gap-1">
            <button
              type="button"
              onClick={() => {
                onLinkClick?.();
                onOpenShortcuts();
              }}
              aria-label="Keyboard shortcuts"
              title="Keyboard shortcuts (?)"
              className="rounded-md p-1.5 text-[var(--cd-faint,#7d7d86)] transition-colors hover:bg-[var(--cd-surface,#111113)] hover:text-[var(--cd-text,#e9e9e7)] cursor-pointer"
            >
              <Keyboard className="size-3.5" aria-hidden="true" />
            </button>

            <form action={logoutAction}>
              <button
                type="submit"
                aria-label="Sign out"
                title="Sign out"
                className="rounded-md p-1.5 text-[var(--cd-faint,#7d7d86)] transition-colors hover:bg-[var(--cd-surface,#111113)] hover:text-[var(--cd-bad,#f87171)] cursor-pointer"
              >
                <LogOut className="size-3.5" aria-hidden="true" />
              </button>
            </form>
          </div>
        </div>
      </div>
    </div>
  );

  return (
    <>
      {/* Desktop 232px fixed left rail */}
      <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-[232px] lg:shrink-0 lg:flex-col lg:border-r lg:border-[var(--cd-line,#222226)] lg:bg-[var(--cd-bg,#0b0b0c)]">
        {navBody()}
      </aside>

      {/* Narrow-viewport compact top bar (desktop-first collapsible drawer, no bottom tab bar) */}
      <header className="sticky top-0 z-40 flex h-12 items-center justify-between gap-3 border-b border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)]/95 px-3.5 backdrop-blur lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            aria-label="Open navigation menu"
            className="rounded-md border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] p-1.5 text-[var(--cd-text,#e9e9e7)]"
          >
            <Menu className="size-4" />
          </button>
          <Link
            href="/admin"
            className="truncate text-[13px] font-semibold text-[var(--cd-text,#e9e9e7)]"
          >
            JARVIS Deck
          </Link>
        </div>

        <div className="flex items-center gap-1.5">
          <Link
            href="/admin"
            className={cn(
              "rounded-md px-2 py-1 text-xs",
              activeHref === "/admin"
                ? "bg-[var(--cd-surface-2,#17171b)] text-[var(--cd-text,#e9e9e7)]"
                : "text-[var(--cd-muted,#9b9ba3)]",
            )}
          >
            Today
          </Link>
          <Link
            href="/admin/chat"
            className={cn(
              "rounded-md px-2 py-1 text-xs",
              activeHref === "/admin/chat" || activeHref === "/admin/jarvis"
                ? "bg-[var(--cd-surface-2,#17171b)] text-[var(--cd-text,#e9e9e7)]"
                : "text-[var(--cd-muted,#9b9ba3)]",
            )}
          >
            Chat
          </Link>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Open command palette"
            className="rounded-md border border-[var(--cd-line,#222226)] bg-[var(--cd-surface,#111113)] p-1.5 text-[var(--cd-muted,#9b9ba3)]"
          >
            <Search className="size-3.5" />
          </button>
          <NotificationBellButton compact />
        </div>
      </header>

      {/* Narrow-viewport slide-over navigation drawer */}
      {mobileDrawerOpen ? (
        <div
          className="fixed inset-0 z-50 flex bg-black/75 backdrop-blur-[2px] lg:hidden"
          onClick={() => setMobileDrawerOpen(false)}
        >
          <div
            className="relative flex h-full w-[264px] max-w-[82vw] flex-col border-r border-[var(--cd-line,#222226)] bg-[var(--cd-bg,#0b0b0c)]"
            onClick={(e) => e.stopPropagation()}
          >
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={() => setMobileDrawerOpen(false)}
              className="absolute top-3.5 right-3 z-10 rounded-md p-1 text-[var(--cd-muted,#9b9ba3)] hover:text-[var(--cd-text,#e9e9e7)]"
            >
              <X className="size-4" />
            </button>
            {navBody(() => setMobileDrawerOpen(false))}
          </div>
        </div>
      ) : null}
    </>
  );
}
