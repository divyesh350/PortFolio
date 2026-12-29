"use client";

/**
 * @file spatial-shell.tsx
 * @description Responsive JARVIS Spatial App Shell implementing the 4 PRD breakpoints:
 *              - >=1280px: 224px collapsible sidebar + fluid center + optional inspector
 *              - 1024–1279px: 72px icon rail + accessible names/tooltips
 *              - 768–1023px: Compact header + navigation drawer
 *              - 320–767px: 1-column + bottom navigation dock + More sheet
 */

import Link from "next/link";
import { useState } from "react";
import { useIsSpatial } from "./use-is-spatial";
import { SpatialDialog } from "./spatial-dialog";
import { LogoutButton } from "@/components/admin/logout-button";
import { usePathname } from "next/navigation";
import {
  Activity,
  Bot,
  Brain,
  Briefcase,
  CalendarDays,
  FileText,
  FolderOpen,
  Globe,
  Mail,
  MessageSquare,
  MoreHorizontal,
  Menu,
  PanelRightOpen,
  PanelLeftClose,
  PanelLeftOpen,
  Search,
  Settings,
  Sparkles,
  SunMedium,
  Users,
  X,
} from "lucide-react";
import { cn } from "@/lib/cn";
import { useShellUiStore } from "@/lib/jarvis/shell-ui-store";
import { SpatialThemeSwitcher } from "./primitives/theme-switcher";

export const PRIMARY_NAV = [
  { href: "/today", label: "Today", icon: SunMedium },
  { href: "/chat", label: "Chat", icon: MessageSquare },
  { href: "/tasks", label: "Agent runs", icon: Activity },
  { href: "/life-os", label: "Life OS", icon: CalendarDays },
  { href: "/artifacts", label: "Library", icon: FolderOpen },
] as const;

export const MORE_NAV_GROUPS = [
  {
    heading: "Knowledge",
    items: [
      { href: "/brain", label: "Brain", icon: Brain },
      { href: "/obsidian", label: "Obsidian", icon: FileText },
    ],
  },
  {
    heading: "Work",
    items: [
      { href: "/mail", label: "Mail", icon: Mail },
      { href: "/browser", label: "Browser", icon: Globe },
    ],
  },
  {
    heading: "Jobs",
    items: [
      { href: "/career", label: "Career", icon: Briefcase },
      { href: "/recruiter", label: "Recruiter", icon: Users },
    ],
  },
  {
    heading: "Manage",
    items: [
      { href: "/agents", label: "Agents", icon: Bot },
      { href: "/skills", label: "Skills", icon: Sparkles },
      { href: "/settings", label: "Settings", icon: Settings },
    ],
  },
] as const;

function isActivePath(pathname: string, href: string): boolean {
  return pathname === href || pathname.startsWith(`${href}/`);
}

export function SpatialShell({
  title,
  inspector,
  children,
  className,
  immersive = false,
}: {
  title: string;
  inspector?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
  immersive?: boolean;
}) {
  const pathname = usePathname() ?? "";
  const [showInspector, setShowInspector] = useState(false);
  const sidebarCollapsed = useShellUiStore((s) => s.sidebarCollapsed);
  const toggleSidebar = useShellUiStore((s) => s.toggleSidebar);
  const setCommandOpen = useShellUiStore((s) => s.setCommandOpen);
  const mobileMoreOpen = useShellUiStore((s) => s.mobileMoreOpen);
  const setMobileMoreOpen = useShellUiStore((s) => s.setMobileMoreOpen);
  const keyboardOpen = useShellUiStore((s) => s.keyboardOpen);

  return (
    <div
      className={cn(
        "jv-shell flex min-h-dvh w-full bg-jv-bg text-jv-ink",
        immersive && "jv-shell-immersive h-dvh overflow-hidden",
        keyboardOpen && "jv-keyboard-open",
      )}
    >
      {/* Desktop sidebar (>=1280px collapsible, 1024-1279px icon rail) */}
      <aside
        aria-label="Primary navigation"
        className={cn(
          "jv-d3 sticky top-0 hidden h-dvh shrink-0 flex-col border-y-0 border-l-0 transition-[width] duration-150 lg:flex",
          sidebarCollapsed ? "w-[72px]" : "lg:w-[72px] xl:w-[224px]",
        )}
      >
        <div className="flex h-16 items-center justify-between px-3">
          <Link
            href="/today"
            className={cn(
              "font-semibold tracking-wide-brand text-jv-ink no-underline",
              sidebarCollapsed
                ? "mx-auto text-xs"
                : "text-sm lg:sr-only xl:not-sr-only",
            )}
          >
            {sidebarCollapsed ? "J" : "JARVIS"}
          </Link>
          <button
            type="button"
            onClick={toggleSidebar}
            aria-label={
              sidebarCollapsed ? "Expand sidebar" : "Collapse sidebar"
            }
            className="hidden size-10 place-items-center rounded-lg text-jv-muted hover:bg-jv-well hover:text-jv-ink xl:grid"
          >
            {sidebarCollapsed ? (
              <PanelLeftOpen className="size-4" aria-hidden="true" />
            ) : (
              <PanelLeftClose className="size-4" aria-hidden="true" />
            )}
          </button>
        </div>

        <nav className="flex flex-1 flex-col gap-1 overflow-y-auto px-2 pb-4">
          {PRIMARY_NAV.map((item) => {
            const Icon = item.icon;
            const active = isActivePath(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                title={item.label}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "jv-pressable flex min-h-11 items-center gap-3 rounded-xl px-3 text-sm font-medium no-underline",
                  active
                    ? "jv-d2 text-jv-accent"
                    : "text-jv-muted hover:bg-jv-well hover:text-jv-ink",
                  sidebarCollapsed && "justify-center px-0",
                )}
              >
                <Icon className="size-4 shrink-0" aria-hidden="true" />
                <span
                  className={cn(
                    "truncate",
                    sidebarCollapsed ? "sr-only" : "lg:sr-only xl:not-sr-only",
                  )}
                >
                  {item.label}
                </span>
              </Link>
            );
          })}

          <div className="my-2 border-t border-jv-line" />

          {MORE_NAV_GROUPS.map((group) => (
            <div key={group.heading} className="space-y-0.5">
              <p
                className={cn(
                  "px-3 pt-2 pb-1 font-mono text-[10px] tracking-wider text-jv-faint uppercase",
                  sidebarCollapsed ? "sr-only" : "lg:sr-only xl:not-sr-only",
                )}
              >
                {group.heading}
              </p>
              {group.items.map((item) => {
                const Icon = item.icon;
                const active = isActivePath(pathname, item.href);
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    title={item.label}
                    aria-current={active ? "page" : undefined}
                    className={cn(
                      "flex min-h-10 items-center gap-3 rounded-xl px-3 text-[13px] no-underline",
                      active
                        ? "bg-jv-accent-soft font-medium text-jv-accent"
                        : "text-jv-muted hover:bg-jv-well hover:text-jv-ink",
                      sidebarCollapsed && "justify-center px-0",
                    )}
                  >
                    <Icon className="size-4 shrink-0" aria-hidden="true" />
                    <span
                      className={cn(
                        "truncate",
                        sidebarCollapsed
                          ? "sr-only"
                          : "lg:sr-only xl:not-sr-only",
                      )}
                    >
                      {item.label}
                    </span>
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>

        <div className="border-t border-jv-line p-2">
          <div className={cn(sidebarCollapsed ? "hidden" : "hidden xl:block")}>
            <SpatialThemeSwitcher compact />
          </div>
          <LogoutButton redirectTo="/login" className="jv-signout" />
        </div>
      </aside>

      {/* Main content area */}
      <div className="flex min-h-0 min-w-0 flex-1 flex-col">
        <header className="jv-shell-header jv-d3 sticky top-0 z-20 flex h-14 shrink-0 items-center justify-between gap-3 px-4 md:px-6">
          <button
            type="button"
            aria-label="Open navigation"
            aria-haspopup="dialog"
            onClick={() => setMobileMoreOpen(true)}
            className="hidden size-11 shrink-0 place-items-center rounded-xl text-jv-muted md:grid"
          >
            <Menu className="size-5" aria-hidden="true" />
          </button>
          <p className="min-w-0 flex-1 truncate text-lg font-semibold tracking-tight text-jv-ink">
            {title}
          </p>
          <div className="flex shrink-0 items-center gap-2">
            {inspector ? (
              <button
                type="button"
                aria-label="Open context inspector"
                onClick={() => setShowInspector(true)}
                className="grid size-11 place-items-center rounded-xl text-jv-muted xl:hidden"
              >
                <PanelRightOpen className="size-5" aria-hidden="true" />
              </button>
            ) : null}
            <button
              type="button"
              onClick={() => setCommandOpen(true)}
              aria-label="Search (Command K)"
              className="jv-d1 jv-pressable inline-flex min-h-10 items-center gap-2 rounded-full px-3 text-xs text-jv-muted hover:text-jv-ink"
            >
              <Search className="size-3.5" aria-hidden="true" />
              <span className="hidden sm:inline">Search</span>
              <kbd className="hidden rounded-sm border border-jv-line px-1 font-mono text-[10px] sm:inline">
                ⌘K
              </kbd>
            </button>
          </div>
        </header>

        <div className="flex min-h-0 min-w-0 flex-1">
          <main
            className={cn(
              "jv-workspace min-h-0 min-w-0 flex-1",
              immersive
                ? "flex flex-col overflow-hidden pb-(--jv-dock-space) md:pb-0"
                : "px-4 py-5 pb-24 md:px-6 md:pb-8 lg:px-8",
              className,
            )}
          >
            {children}
          </main>
          {inspector ? (
            <aside
              aria-label="Context inspector"
              className="hidden w-[340px] shrink-0 border-l border-jv-line p-4 xl:block"
            >
              {inspector}
            </aside>
          ) : null}
        </div>
      </div>

      {/* Compact mobile bottom navigation dock (hidden while software keyboard is open) */}
      {!keyboardOpen ? (
        <nav
          aria-label="Mobile navigation"
          className="jv-d3 jv-mobile-dock fixed inset-x-2 bottom-2 z-30 flex items-center justify-around rounded-full px-1.5 py-1 pb-[max(0.25rem,env(safe-area-inset-bottom))] md:hidden"
        >
          {PRIMARY_NAV.slice(0, 4).map((item) => {
            const Icon = item.icon;
            const active = isActivePath(pathname, item.href);
            return (
              <Link
                key={item.href}
                href={item.href}
                aria-current={active ? "page" : undefined}
                className={cn(
                  "flex min-h-11 min-w-0 flex-1 flex-col items-center justify-center rounded-full px-1 text-[11px] font-medium no-underline",
                  active ? "text-jv-accent" : "text-jv-muted",
                )}
              >
                <Icon className="size-4" aria-hidden="true" />
                <span className="mt-0.5 truncate">{item.label}</span>
              </Link>
            );
          })}
          <button
            type="button"
            onClick={() => setMobileMoreOpen(true)}
            aria-label="More workspaces"
            aria-expanded={mobileMoreOpen}
            className="flex min-h-11 min-w-11 flex-col items-center justify-center rounded-full px-1.5 text-[11px] font-medium text-jv-muted"
          >
            <MoreHorizontal className="size-4" aria-hidden="true" />
            <span className="mt-0.5">More</span>
          </button>
        </nav>
      ) : null}

      {/* Mobile More Sheet */}
      {mobileMoreOpen ? (
        <SpatialDialog
          label="All workspaces"
          onClose={() => setMobileMoreOpen(false)}
          className="m-0 mt-auto w-full max-w-none rounded-t-(--jv-radius-sheet) p-5 md:m-auto md:max-w-xl md:rounded-(--jv-radius-sheet)"
        >
          <div className="mb-4 flex items-center justify-between">
            <h2 className="text-base font-semibold">Workspaces</h2>
            <button
              type="button"
              aria-label="Close workspaces menu"
              onClick={() => setMobileMoreOpen(false)}
              className="grid size-11 place-items-center rounded-full hover:bg-jv-well"
            >
              <X className="size-5" aria-hidden="true" />
            </button>
          </div>
          <div className="space-y-4">
            <div className="grid grid-cols-2 gap-2">
              {PRIMARY_NAV.map((item) => {
                const Icon = item.icon;
                return (
                  <Link
                    key={item.href}
                    href={item.href}
                    aria-current={
                      isActivePath(pathname, item.href) ? "page" : undefined
                    }
                    onClick={() => setMobileMoreOpen(false)}
                    className="jv-d1 flex min-h-12 items-center gap-3 rounded-xl px-3 text-sm no-underline aria-[current=page]:text-jv-accent"
                  >
                    <Icon className="size-4" aria-hidden="true" />
                    {item.label}
                  </Link>
                );
              })}
            </div>
            {MORE_NAV_GROUPS.map((group) => (
              <div key={group.heading} className="space-y-1.5">
                <p className="font-mono text-[11px] tracking-wider text-jv-muted uppercase">
                  {group.heading}
                </p>
                <div className="grid grid-cols-2 gap-2">
                  {group.items.map((item) => {
                    const Icon = item.icon;
                    return (
                      <Link
                        key={item.href}
                        href={item.href}
                        aria-current={
                          isActivePath(pathname, item.href) ? "page" : undefined
                        }
                        onClick={() => setMobileMoreOpen(false)}
                        className="jv-d1 flex min-h-12 items-center gap-2.5 rounded-xl px-3 text-sm no-underline"
                      >
                        <Icon className="size-4 shrink-0" aria-hidden="true" />
                        <span className="truncate">{item.label}</span>
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
            <div className="border-t border-jv-line pt-4">
              <p className="mb-2 font-mono text-[11px] tracking-wider text-jv-muted uppercase">
                Appearance
              </p>
              <SpatialThemeSwitcher />
              <LogoutButton redirectTo="/login" className="jv-signout" />
            </div>
          </div>
        </SpatialDialog>
      ) : null}
      {showInspector && inspector ? (
        <SpatialDialog
          label="Context inspector"
          onClose={() => setShowInspector(false)}
          className="m-auto w-[min(92vw,28rem)] rounded-(--jv-radius-sheet) p-4"
        >
          <div className="mb-3 flex items-center justify-between">
            <h2 className="font-semibold">Context</h2>
            <button
              type="button"
              aria-label="Close context inspector"
              onClick={() => setShowInspector(false)}
              className="grid size-11 place-items-center"
            >
              <X className="size-5" />
            </button>
          </div>
          {inspector}
        </SpatialDialog>
      ) : null}
    </div>
  );
}

/** Wrap viewport-oriented workspaces without changing the legacy route. */
export function SpatialImmersiveWorkspace({
  title,
  children,
}: {
  title: string;
  children: React.ReactNode;
}) {
  const spatial = useIsSpatial();
  return spatial ? (
    <SpatialShell title={title} immersive>
      {children}
    </SpatialShell>
  ) : (
    <>{children}</>
  );
}
