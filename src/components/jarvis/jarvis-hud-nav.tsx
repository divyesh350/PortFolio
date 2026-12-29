/**
 * @file jarvis-hud-nav.tsx
 * @description Monochrome frosted-glass navigation pill shared across the JARVIS OS
 *              routes (`/today`, `/brain`, `/chat`, `/life-os`, `/obsidian`, etc.).
 *
 * @author Divyesh
 * @created 2026-12-15
 */

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { useRef, useState } from "react";
import { Menu, Search, X } from "lucide-react";
import { LogoutButton } from "@/components/admin/logout-button";
import { SpatialThemeSwitcher } from "@/components/jarvis/spatial/primitives/theme-switcher";
import { SpatialShell } from "@/components/jarvis/spatial/spatial-shell";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";
import { useShellUiStore } from "@/lib/jarvis/shell-ui-store";
import { cn } from "@/lib/cn";

const ROUTE_TITLES: Record<string, string> = {
  "/today": "Today",
  "/chat": "Chat",
  "/tasks": "Agent runs",
  "/life-os": "Life OS",
  "/artifacts": "Library",
  "/brain": "Brain",
  "/obsidian": "Obsidian",
  "/mail": "Mail",
  "/browser": "Browser",
  "/career": "Career",
  "/recruiter": "Recruiter",
  "/agents": "Agents",
  "/skills": "Skills",
  "/settings": "Settings",
};

const groups = [
  { label: "Today", links: [{ href: "/today", label: "Today" }] },
  { label: "Chat", links: [{ href: "/chat", label: "Chat" }] },
  { label: "Tasks", links: [{ href: "/tasks", label: "Tasks" }] },
  { label: "Agents", links: [{ href: "/agents", label: "Agents" }] },
  { label: "Inbox", links: [{ href: "/mail", label: "Mail and approvals" }] },
  {
    label: "Plan",
    links: [
      { href: "/life-os", label: "Life OS" },
      { href: "/career", label: "Career" },
    ],
  },
  {
    label: "Knowledge",
    links: [
      { href: "/brain", label: "Brain" },
      { href: "/obsidian", label: "Obsidian" },
      { href: "/artifacts", label: "Drive and artifacts" },
    ],
  },
  {
    label: "Automate",
    links: [
      { href: "/skills", label: "Skills" },
      { href: "/browser", label: "Browser" },
    ],
  },
  { label: "Settings", links: [{ href: "/settings", label: "Settings" }] },
];
export const JARVIS_NAV_ITEMS = groups.flatMap((group) => group.links);

interface JarvisHudNavProps {
  compact?: boolean;
  className?: string;
}

export function JarvisHudNav({
  compact = false,
  className,
}: JarvisHudNavProps) {
  const pathname = usePathname();

  const dialog = useRef<HTMLDialogElement>(null);
  const [selection, select] = useState<(typeof groups)[number]>();
  return (
    <nav
      aria-label="JARVIS navigation"
      className={cn(
        "pointer-events-auto inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-cd-line bg-cd-surface/80 px-2 py-1 backdrop-blur-md",
        className,
      )}
    >
      {groups.map((group) => {
        const active = group.links.some(
          (link) =>
            pathname === link.href || pathname.startsWith(link.href + "/"),
        );
        const style = cn(
          "shrink-0 rounded-full px-2.5 py-1 font-mono text-3xs tracking-label uppercase no-underline transition-colors",
          active
            ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
            : "text-cd-muted hover:text-cd-text",
        );
        const first = group.links[0];
        if (group.links.length === 1 && first)
          return (
            <Link
              key={group.label}
              href={first.href}
              aria-current={active ? "page" : undefined}
              className={style}
            >
              {group.label}
            </Link>
          );
        return (
          <button
            key={group.label}
            type="button"
            aria-haspopup="dialog"
            className={style}
            onClick={() => {
              select(group);
              dialog.current?.showModal();
            }}
          >
            {group.label}
          </button>
        );
      })}
      <dialog
        ref={dialog}
        aria-label={selection?.label ?? "Workspaces"}
        className="m-auto w-[min(24rem,92vw)] space-y-2 rounded-2xl border border-cd-line bg-cd-surface p-4 text-cd-text backdrop:bg-black/70"
      >
        <header className="flex items-center justify-between">
          <h2 className="font-semibold">{selection?.label}</h2>
          <button
            type="button"
            className="grid size-11 place-items-center"
            aria-label="Close navigation"
            onClick={() => dialog.current?.close()}
          >
            <X className="size-5" />
          </button>
        </header>
        {selection?.links.map((link) => (
          <Link
            key={link.href}
            className="block rounded-lg bg-cd-surface-2 p-3 text-sm no-underline aria-[current=page]:font-bold"
            href={link.href}
            aria-current={pathname === link.href ? "page" : undefined}
            onClick={() => dialog.current?.close()}
          >
            {link.label}
          </Link>
        ))}
      </dialog>
      {!compact ? (
        <span className="ml-1 shrink-0 border-l border-cd-line pl-1.5">
          <LogoutButton redirectTo="/login" compact />
        </span>
      ) : null}
    </nav>
  );
}

function MobileNavigation() {
  const dialog = useRef<HTMLDialogElement>(null);
  const pathname = usePathname();
  const current = JARVIS_NAV_ITEMS.find(
    (item) => pathname === item.href || pathname.startsWith(item.href + "/"),
  );
  return (
    <>
      <button
        type="button"
        className="flex min-h-11 items-center gap-2 rounded-lg px-3 text-sm font-medium hover:bg-cd-surface-2 lg:hidden"
        aria-haspopup="dialog"
        aria-label="Open navigation"
        onClick={() => dialog.current?.showModal()}
      >
        {current?.label ?? "Menu"} <Menu className="size-5" aria-hidden />
      </button>
      <dialog
        ref={dialog}
        aria-labelledby="workspace-nav-title"
        className="fixed inset-x-0 top-2 mx-auto mb-auto w-[calc(100%-1rem)] max-w-md rounded-2xl border border-cd-line-strong bg-cd-surface p-4 text-cd-text backdrop:bg-black/70"
      >
        <div className="flex items-center justify-between pb-3">
          <h2 id="workspace-nav-title" className="text-base font-semibold">
            Workspaces
          </h2>
          <button
            type="button"
            aria-label="Close navigation"
            onClick={() => dialog.current?.close()}
            className="grid size-11 place-items-center rounded-full hover:bg-cd-surface-2"
          >
            <X className="size-5" />
          </button>
        </div>
        <nav
          aria-label="Mobile workspaces"
          className="mb-3 grid grid-cols-2 gap-2"
        >
          {JARVIS_NAV_ITEMS.map((item) => (
            <Link
              key={item.href}
              href={item.href}
              onClick={() => dialog.current?.close()}
              aria-current={current === item ? "page" : undefined}
              className="flex min-h-12 items-center rounded-lg bg-cd-surface-2 px-4 text-sm font-medium no-underline aria-[current=page]:bg-cd-btn-bg aria-[current=page]:text-cd-btn-ink"
            >
              {item.label}
            </Link>
          ))}
        </nav>
        <LogoutButton redirectTo="/login" />
      </dialog>
    </>
  );
}
export function JarvisPageHeader({ title = "JARVIS" }: { title?: string }) {
  const isSpatial = useIsSpatial();
  const setCommandOpen = useShellUiStore((s) => s.setCommandOpen);
  return (
    <header className="sticky top-0 z-20 border-b border-cd-line bg-cd-surface/85 backdrop-blur-md">
      <div className="mx-auto flex h-14 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 lg:h-16 lg:px-8">
        <Link
          href="/today"
          className="shrink-0 font-mono text-sm font-semibold tracking-[0.16em] text-cd-text uppercase no-underline"
        >
          {title}
        </Link>
        <div className="flex min-w-0 flex-1 items-center justify-end gap-2">
          {isSpatial ? (
            <>
              <button
                type="button"
                onClick={() => setCommandOpen(true)}
                aria-label="Search (Command K)"
                className="jv-d1 jv-pressable inline-flex min-h-9 items-center gap-1.5 rounded-full px-3 text-xs text-jv-muted hover:text-jv-ink"
              >
                <Search className="size-3.5" aria-hidden="true" />
                <span className="hidden sm:inline">Search</span>
              </button>
              <div className="hidden sm:block">
                <SpatialThemeSwitcher compact />
              </div>
            </>
          ) : null}
          <MobileNavigation />
          <JarvisHudNav className="hidden lg:inline-flex" />
        </div>
      </div>
    </header>
  );
}

export function JarvisPageShell({
  title = "JARVIS",
  children,
  className,
}: {
  title?: string;
  children: React.ReactNode;
  className?: string;
}) {
  const isSpatial = useIsSpatial();
  const pathname = usePathname() ?? "";

  if (isSpatial) {
    const matched = Object.entries(ROUTE_TITLES).find(
      ([prefix]) => pathname === prefix || pathname.startsWith(`${prefix}/`),
    );
    const resolvedTitle =
      title !== "JARVIS" ? title : (matched?.[1] ?? "JARVIS");
    return (
      <SpatialShell title={resolvedTitle} className={className}>
        <div className="mx-auto w-full max-w-6xl min-w-0">{children}</div>
      </SpatialShell>
    );
  }

  return (
    <div className="relative flex min-h-screen flex-col bg-cd-bg text-cd-text">
      <div
        aria-hidden="true"
        className="pointer-events-none fixed inset-0 opacity-25"
        style={{
          backgroundImage:
            "radial-gradient(rgba(233,233,231,0.16) 1px, transparent 1px)",
          backgroundSize: "24px 24px",
        }}
      />
      <JarvisPageHeader title={title} />
      <main
        className={cn(
          "relative z-10 mx-auto w-full max-w-6xl min-w-0 flex-1 px-4 py-5 sm:px-6 sm:py-8 lg:px-8",
          className,
        )}
      >
        {children}
      </main>
    </div>
  );
}

export interface JarvisBannerNotice {
  tone: "ok" | "bad";
  text: string;
}

export function JarvisStatusBanner({
  notice,
  onDismiss,
}: {
  notice: JarvisBannerNotice | null;
  onDismiss: () => void;
}) {
  if (!notice) return null;
  return (
    <div
      role={notice.tone === "bad" ? "alert" : "status"}
      className={cn(
        "mb-6 flex items-center justify-between gap-3 rounded-xl border px-4 py-2.5 font-mono text-xs backdrop-blur-md",
        notice.tone === "ok"
          ? "border-cd-ok/40 bg-cd-ok/10 text-cd-ok"
          : "border-cd-bad/40 bg-cd-bad/10 text-cd-bad",
      )}
    >
      <span>{notice.text}</span>
      <button
        type="button"
        onClick={onDismiss}
        aria-label="Dismiss notice"
        className="grid size-10 shrink-0 place-items-center rounded-md opacity-80 hover:opacity-100"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
