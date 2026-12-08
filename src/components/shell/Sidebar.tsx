/**
 * @file Sidebar.tsx
 * @description Command Deck v9 `232px` desktop left sidebar with Command/Workspace/System
 *              navigation groups, `⌘K` search trigger, StatusChip footer, notification bell,
 *              keyboard shortcut trigger, and collapsible narrow-screen drawer (no bottom-tab bar).
 */

"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { usePathname, useRouter } from "next/navigation";
import {
  Activity,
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
import { useAssistantName } from "@/context/assistant-name-context";
import { resolveAssistantName } from "@/lib/assistant-name";
import { cn } from "@/lib/cn";

interface SidebarProps {
  userNameSlot: React.ReactNode;
  assistantName?: string;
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
    case "usage":
      return <Activity className={cls} aria-hidden="true" />;
    default:
      return <CalendarDays className={cls} aria-hidden="true" />;
  }
}

export function Sidebar({
  userNameSlot,
  assistantName: assistantNameProp,
  onOpenCommandPalette,
  onOpenShortcuts,
}: SidebarProps) {
  const { assistantName: ctxAssistantName } = useAssistantName();
  const displayAssistantName = resolveAssistantName(
    assistantNameProp ?? ctxAssistantName,
  );
  const assistantInitial = displayAssistantName.charAt(0).toUpperCase() || "J";
  const pathname = usePathname();
  const router = useRouter();
  const activeHref = resolveActiveAdminNavHref(pathname);
  const [mobileDrawerOpen, setMobileDrawerOpen] = useState(false);

  async function handleSignOut() {
    await fetch("/api/admin/auth/logout", { method: "POST" }).catch(() => {});
    router.push("/admin/login");
    router.refresh();
  }

  const navBody = (onLinkClick?: () => void) => (
    <div className="flex h-full flex-col">
      {/* Brand + Command Palette Trigger */}
      <div className="space-y-3 border-b border-cd-line p-3.5">
        <div className="flex items-center justify-between gap-2">
          <Link
            href="/admin"
            onClick={onLinkClick}
            className="flex min-w-0 items-center gap-2 rounded-md focus-visible:outline-hidden"
          >
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md border border-cd-line-strong bg-cd-surface font-mono text-2xs font-semibold text-cd-text">
              {assistantInitial}
            </span>
            <span className="truncate text-compact font-semibold tracking-tight text-cd-text">
              {displayAssistantName} Deck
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
          className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-surface px-2.5 py-1.5 text-left text-xs text-cd-faint transition-colors hover:border-cd-line-strong hover:text-cd-muted"
        >
          <span className="flex items-center gap-2">
            <Search className="size-3.5" aria-hidden="true" />
            <span>Search or run...</span>
          </span>
          <kbd className="rounded-sm border border-cd-line-strong px-1.5 py-0.5 font-mono text-3xs">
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
              <p className="mb-1.5 px-2 font-mono text-3xs tracking-eyebrow text-cd-faint uppercase">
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
                        "group flex items-center justify-between gap-2 rounded-md px-2.5 py-1.5 text-compact transition-colors",
                        isActive
                          ? "bg-cd-surface-2 font-medium text-cd-text"
                          : "text-cd-muted hover:bg-cd-surface hover:text-cd-text",
                      )}
                    >
                      <span className="flex min-w-0 items-center gap-2.5">
                        <span
                          className={cn(
                            "transition-colors",
                            isActive
                              ? "text-cd-text"
                              : "text-cd-faint group-hover:text-cd-muted",
                          )}
                        >
                          {renderNavIcon(item.iconName)}
                        </span>
                        <span className="truncate">{item.label}</span>
                      </span>
                      {item.shortcut ? (
                        <kbd className="hidden font-mono text-3xs text-cd-faint opacity-0 transition-opacity group-hover:opacity-100 lg:inline">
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
      <div className="space-y-2.5 border-t border-cd-line p-3">
        <StatusChip onNavigate={onLinkClick} />

        <div className="flex items-center justify-between gap-2 px-1 pt-0.5 text-xs text-cd-muted">
          <div className="min-w-0">
            <p className="truncate text-xs font-medium text-cd-text">
              {userNameSlot}
            </p>
            <Link
              href="/"
              className="text-2xs text-cd-faint hover:text-cd-muted"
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
              className="cursor-pointer rounded-md p-1.5 text-cd-faint transition-colors hover:bg-cd-surface hover:text-cd-text"
            >
              <Keyboard className="size-3.5" aria-hidden="true" />
            </button>

            <button
              type="button"
              onClick={handleSignOut}
              aria-label="Sign out"
              title="Sign out"
              className="cursor-pointer rounded-md p-1.5 text-cd-faint transition-colors hover:bg-cd-surface hover:text-cd-bad"
            >
              <LogOut className="size-3.5" aria-hidden="true" />
            </button>
          </div>
        </div>
      </div>
    </div>
  );

  const mobileDialogRef = useRef<HTMLDialogElement | null>(null);

  useEffect(() => {
    const dialog = mobileDialogRef.current;
    if (!dialog || !mobileDrawerOpen) return;

    dialog.setAttribute("closedby", "any");
    if (!dialog.open) {
      dialog.showModal();
    }

    return () => {
      if (dialog.open) {
        dialog.close();
      }
    };
  }, [mobileDrawerOpen]);

  return (
    <>
      {/* Desktop 232px fixed left rail */}
      <aside className="hidden lg:sticky lg:top-0 lg:flex lg:h-screen lg:w-[232px] lg:shrink-0 lg:flex-col lg:border-r lg:border-cd-line lg:bg-cd-bg">
        {navBody()}
      </aside>

      {/* Narrow-viewport compact top bar (desktop-first collapsible drawer, no bottom tab bar) */}
      <header className="sticky top-0 z-40 flex h-12 items-center justify-between gap-3 border-b border-cd-line bg-cd-bg/95 px-3.5 backdrop-blur-sm lg:hidden">
        <div className="flex min-w-0 items-center gap-2.5">
          <button
            type="button"
            onClick={() => setMobileDrawerOpen(true)}
            aria-label="Open navigation menu"
            className="rounded-md border border-cd-line bg-cd-surface p-1.5 text-cd-text"
          >
            <Menu className="size-4" />
          </button>
          <Link
            href="/admin"
            className="truncate text-compact font-semibold text-cd-text"
          >
            {displayAssistantName} Deck
          </Link>
        </div>

        <div className="flex items-center gap-1.5">
          <Link
            href="/admin"
            className={cn(
              "rounded-md px-2 py-1 text-xs",
              activeHref === "/admin"
                ? "bg-cd-surface-2 text-cd-text"
                : "text-cd-muted",
            )}
          >
            Today
          </Link>
          <Link
            href="/admin/chat"
            className={cn(
              "rounded-md px-2 py-1 text-xs",
              activeHref === "/admin/chat" || activeHref === "/admin/jarvis"
                ? "bg-cd-surface-2 text-cd-text"
                : "text-cd-muted",
            )}
          >
            Chat
          </Link>
          <button
            type="button"
            onClick={onOpenCommandPalette}
            aria-label="Open command palette"
            className="rounded-md border border-cd-line bg-cd-surface p-1.5 text-cd-muted"
          >
            <Search className="size-3.5" />
          </button>
          <NotificationBellButton compact />
        </div>
      </header>

      {/* Narrow-viewport slide-over navigation drawer */}
      {mobileDrawerOpen ? (
        <dialog
          ref={mobileDialogRef}
          aria-label="Navigation menu"
          onCancel={(e) => {
            e.preventDefault();
            setMobileDrawerOpen(false);
          }}
          onClick={(e) => {
            if (e.target === mobileDialogRef.current) {
              setMobileDrawerOpen(false);
            }
          }}
          className="fixed inset-y-0 right-auto left-0 m-0 flex h-dvh max-h-none w-[264px] max-w-[82vw] flex-col overflow-hidden overscroll-contain border-0 border-r border-cd-line bg-cd-bg p-0 text-cd-text backdrop:bg-black/75 backdrop:backdrop-blur-[2px] lg:hidden"
        >
          <div className="relative flex size-full flex-col">
            <button
              type="button"
              aria-label="Close navigation menu"
              onClick={() => setMobileDrawerOpen(false)}
              className="absolute top-3.5 right-3 z-10 cursor-pointer rounded-md p-1 text-cd-muted hover:text-cd-text"
            >
              <X className="size-4" />
            </button>
            {navBody(() => setMobileDrawerOpen(false))}
          </div>
        </dialog>
      ) : null}
    </>
  );
}
