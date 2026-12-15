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
import { LogoutButton } from "@/components/admin/logout-button";
import { cn } from "@/lib/cn";

export const JARVIS_NAV_ITEMS = [
  { href: "/today", label: "Today" },
  { href: "/brain", label: "Brain" },
  { href: "/chat", label: "Chat" },
  { href: "/life-os", label: "Life OS" },
  { href: "/obsidian", label: "Obsidian" },
  { href: "/skills", label: "Skills" },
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
        "pointer-events-auto inline-flex flex-wrap items-center justify-center gap-1 rounded-full border border-cd-line bg-cd-surface/80 px-2 py-1 backdrop-blur-md",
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
              "rounded-full px-2.5 py-1 font-mono text-3xs tracking-label uppercase no-underline transition-colors",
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
        <span className="ml-1 border-l border-cd-line pl-1.5">
          <LogoutButton redirectTo="/login" compact />
        </span>
      ) : null}
    </nav>
  );
}

export function JarvisPageHeader({ title = "JARVIS" }: { title?: string }) {
  return (
    <header className="sticky top-0 z-10 border-b border-cd-line bg-cd-surface/85 backdrop-blur-md">
      <div className="mx-auto flex h-16 max-w-5xl items-center justify-between gap-4 px-4 sm:px-6 lg:px-8">
        <Link
          href="/today"
          className="font-mono text-sm font-semibold tracking-[0.16em] text-cd-text uppercase no-underline"
        >
          {title}
        </Link>
        <JarvisHudNav />
      </div>
    </header>
  );
}
