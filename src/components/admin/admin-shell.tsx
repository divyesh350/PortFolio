/**
 * @file admin-shell.tsx
 * @description Master navigation shell for the authenticated admin dashboard.
 *              Organized into two distinct operational groups: Site CMS and JARVIS Operations.
 *
 * @responsibilities
 * - Render sticky executive top bar with user identity and sign-out action.
 * - Render grouped navigation: Site (Overview, Projects, Experience, Skills)
 *   and JARVIS (Center, Finance, Brain, Keys).
 * - Enforce active link indicator and token-based typography/colors.
 *
 * @dependencies
 * - src/components/ui/button.tsx
 * - src/server/actions/auth.actions.ts
 *
 * @usedBy
 * - src/app/admin/(dashboard)/layout.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/server/actions/auth.actions";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

interface AdminShellProps {
  children: React.ReactNode;
  userName: string;
}

const navGroups = [
  {
    group: "Site CMS",
    links: [
      { href: "/admin", label: "Overview" },
      { href: "/admin/projects", label: "Projects" },
      { href: "/admin/experience", label: "Experience" },
      { href: "/admin/skills", label: "Skills" },
    ],
  },
  {
    group: "JARVIS Operations",
    links: [
      { href: "/admin/jarvis", label: "Center" },
      { href: "/admin/jarvis/finance", label: "Finance" },
      { href: "/admin/brain", label: "Brain" },
      { href: "/admin/settings", label: "Keys" },
    ],
  },
];

export function AdminShell({ children, userName }: AdminShellProps) {
  const pathname = usePathname();

  const isLinkActive = (href: string) => {
    if (href === "/admin") {
      return pathname === "/admin";
    }
    return pathname === href || pathname.startsWith(href + "/");
  };

  return (
    <div className="min-h-screen bg-bg text-ink">
      {/* Top Header Bar */}
      <header className="border-b border-line px-4 py-3 sm:px-6 bg-surface/50 backdrop-blur-sm sticky top-0 z-30">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          <input type="hidden" value={userName} readOnly aria-hidden />
          <div className="flex items-center gap-3">
            <Link href="/admin" className="group">
              <p className="font-display text-xl font-black uppercase text-gold tracking-wider group-hover:text-gold/90 transition-colors">
                Portfolio Admin
              </p>
            </Link>
            <span className="text-line text-sm hidden sm:inline">|</span>
            <span className="text-xs font-mono text-mute hidden sm:inline">
              {userName}
            </span>
          </div>

          <div className="flex items-center gap-3">
            <Link
              href="/"
              target="_blank"
              rel="noreferrer"
              className="text-xs font-mono text-mute hover:text-ink transition-colors"
            >
              View live site ↗
            </Link>
            <form action={logoutAction}>
              <Button
                type="submit"
                variant="ghost"
                size="sm"
                className="text-xs font-mono text-mute hover:text-red hover:bg-red/10 h-8"
              >
                Sign out
              </Button>
            </form>
          </div>
        </div>
      </header>

      {/* Grouped Secondary Navigation */}
      <nav className="border-b border-line px-4 py-2 sm:px-6 bg-surface/30">
        <div className="mx-auto flex max-w-6xl items-center gap-6 overflow-x-auto">
          {navGroups.map((grp, idx) => (
            <div key={grp.group} className="flex items-center gap-2 shrink-0">
              <span className="text-[10px] font-mono font-bold uppercase tracking-wider text-gold/60 px-1">
                {grp.group}
              </span>
              <div className="flex items-center gap-1">
                {grp.links.map((link) => {
                  const active = isLinkActive(link.href);
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      className={cn(
                        "rounded px-2.5 py-1 text-xs font-mono transition-colors",
                        active
                          ? "bg-gold/15 text-gold font-bold border border-gold/40 shadow-sm"
                          : "text-mute hover:text-ink hover:bg-surface/80",
                      )}
                    >
                      {link.label}
                    </Link>
                  );
                })}
              </div>
              {idx < navGroups.length - 1 && (
                <div
                  className="h-4 w-px bg-line/60 mx-1 shrink-0"
                  aria-hidden
                />
              )}
            </div>
          ))}
        </div>
      </nav>

      {/* Main Content Area */}
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}
