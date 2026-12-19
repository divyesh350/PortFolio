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
import { X } from "lucide-react";
import { LogoutButton } from "@/components/admin/logout-button";
import { cn } from "@/lib/cn";

export const JARVIS_NAV_ITEMS = [
  { href: "/today", label: "Today" },
  { href: "/brain", label: "Brain" },
  { href: "/chat", label: "Chat" },
  { href: "/life-os", label: "Life OS" },
  { href: "/obsidian", label: "Obsidian" },
  { href: "/skills", label: "Skills" },
  { href: "/career", label: "Career" },
  { href: "/browser", label: "Browser" },
  { href: "/artifacts", label: "Artifacts" },
  { href: "/settings", label: "Settings" },
] as const;

interface JarvisHudNavProps {
  compact?: boolean;
  className?: string;
}

export function JarvisHudNav({
  compact = false,
  className,
}: JarvisHudNavProps) {
  const pathname = usePathname();

  return (
    <nav
      aria-label="JARVIS navigation"
      className={cn(
        "pointer-events-auto inline-flex max-w-full items-center gap-1 overflow-x-auto rounded-full border border-cd-line bg-cd-surface/80 px-2 py-1 backdrop-blur-md",
        className,
      )}
    >
      {JARVIS_NAV_ITEMS.map((item) => {
        const active =
          pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            aria-current={active ? "page" : undefined}
            className={cn(
              "shrink-0 rounded-full px-2.5 py-1 font-mono text-3xs tracking-label uppercase no-underline transition-colors",
              active
                ? "bg-cd-btn-bg font-semibold text-cd-btn-ink"
                : "text-cd-muted hover:text-cd-text",
            )}
          >
            {item.label}
          </Link>
        );
      })}
      {!compact ? (
        <span className="ml-1 shrink-0 border-l border-cd-line pl-1.5">
          <LogoutButton redirectTo="/login" compact />
        </span>
      ) : null}
    </nav>
  );
}

export function JarvisPageHeader({ title = "JARVIS" }: { title?: string }) {
  return (
    <header className="sticky top-0 z-20 border-b border-cd-line bg-cd-surface/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-6xl items-center justify-between gap-3 px-4 sm:px-6 lg:px-8">
        <Link
          href="/today"
          className="shrink-0 font-mono text-sm font-semibold tracking-[0.16em] text-cd-text uppercase no-underline"
        >
          {title}
        </Link>
        <div className="flex min-w-0 flex-1 justify-end">
          <JarvisHudNav />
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
          "relative z-10 mx-auto w-full max-w-6xl flex-1 px-4 py-8 sm:px-6 lg:px-8",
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
      role="status"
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
        className="rounded-sm p-0.5 opacity-80 hover:opacity-100"
      >
        <X className="size-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
