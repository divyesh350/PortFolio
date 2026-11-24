/**
 * @file admin-shell.tsx
 * @description Master navigation chrome for the J.A.R.V.I.S. Command Deck.
 *              Replaces traditional top-bar navigation with a fixed Stark-aesthetic
 *              desktop left rail and collapsible mobile switcher.
 *
 * @responsibilities
 * - Render fixed left rail navigation on desktop with SITE and SYSTEMS groups.
 * - Render collapsible top switcher on small screens without duplicate secondary bars.
 * - Display active route indicator as a gold rule on the left edge (no filled pills).
 * - Render live arc ring widget reflecting configured AI provider keys out of 3.
 * - Enforce visible keyboard focus states and reduced-motion compliance.
 *
 * @dependencies
 * - src/lib/cn.ts
 * - src/components/admin/arc-ring.tsx
 * - src/server/actions/auth.actions.ts: logoutAction
 *
 * @usedBy
 * - src/app/admin/(dashboard)/layout.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/server/actions/auth.actions";
import { ArcRing } from "@/components/admin/arc-ring";
import { cn } from "@/lib/cn";

interface AdminShellProps {
  children: React.ReactNode;
  userName: string;
  configuredKeysCount?: number;
}

const navGroups = [
  {
    group: "SITE",
    tagline: "one instrument, then the work",
    links: [
      { href: "/admin", label: "Overview" },
      { href: "/admin/projects", label: "Projects" },
      { href: "/admin/experience", label: "Experience" },
      { href: "/admin/skills", label: "Skills" },
    ],
  },
  {
    group: "SYSTEMS",
    tagline: "autonomous operations",
    links: [
      { href: "/admin/jarvis", label: "Center" },
      { href: "/admin/jarvis/finance", label: "Finance" },
      { href: "/admin/brain", label: "Brain" },
      { href: "/admin/settings", label: "Keys" },
    ],
  },
];

export function AdminShell({
  children,
  userName,
  configuredKeysCount = 0,
}: AdminShellProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  const isLinkActive = (href: string) => {
    if (href === "/admin") {
      return pathname === "/admin";
    }
    return pathname === href || pathname.startsWith(href + "/");
  };

  return (
    <div className="min-h-screen bg-bg text-ink">
      {/* Desktop Fixed Left Rail */}
      <aside
        className="hidden md:flex md:w-64 md:fixed md:inset-y-0 md:flex-col md:justify-between border-r border-line bg-surface/85 backdrop-blur-md p-6 z-30"
        aria-label="Admin command deck sidebar"
      >
        <div className="space-y-8">
          {/* Rail Brand & Executive Identity */}
          <div className="space-y-1">
            <Link
              href="/admin"
              className="group block focus-visible:outline-2 focus-visible:outline-gold focus-visible:outline-offset-2 rounded"
            >
              <p className="font-display text-2xl font-black uppercase text-gold tracking-widest group-hover:text-gold/90 transition-colors">
                J.A.R.V.I.S.
              </p>
            </Link>
            <p className="text-xs font-mono text-ink-soft tracking-wider">
              {userName}
            </p>
            <p className="text-[11px] font-mono text-mute pt-1">
              Autonomous Command Deck
            </p>
          </div>

          {/* Grouped Navigation */}
          <nav className="space-y-6">
            {navGroups.map((grp) => (
              <div key={grp.group} className="space-y-2">
                <div className="px-3">
                  <p className="text-[10px] font-mono font-bold tracking-widest text-mute/80 uppercase">
                    {grp.group}
                  </p>
                </div>
                <div className="space-y-0.5">
                  {grp.links.map((link) => {
                    const active = isLinkActive(link.href);
                    return (
                      <Link
                        key={link.href}
                        href={link.href}
                        className={cn(
                          "relative flex items-center px-3 py-1.5 text-xs font-mono transition-colors border-l-2 focus-visible:outline-2 focus-visible:outline-gold focus-visible:outline-offset-2 rounded-r",
                          active
                            ? "border-gold text-gold font-bold bg-surface/50"
                            : "border-transparent text-mute hover:text-ink hover:bg-surface/30",
                        )}
                      >
                        {link.label}
                      </Link>
                    );
                  })}
                </div>
              </div>
            ))}
          </nav>
        </div>

        {/* Rail Footer: Arc Status & Site Actions */}
        <div className="space-y-3 pt-5 border-t border-line/60">
          <Link
            href="/admin/settings"
            className="group flex items-center gap-2 text-xs font-mono text-arc hover:text-arc/80 transition-colors focus-visible:outline-2 focus-visible:outline-gold focus-visible:outline-offset-2 rounded py-1"
          >
            <ArcRing size="sm" />
            <span>arc link · keys {configuredKeysCount}/3</span>
          </Link>

          <div className="flex items-center justify-between text-xs font-mono text-mute pt-1">
            <Link
              href="/"
              target="_blank"
              rel="noreferrer"
              className="hover:text-ink transition-colors focus-visible:outline-2 focus-visible:outline-gold focus-visible:outline-offset-2 rounded"
            >
              View site ↗
            </Link>
            <form action={logoutAction}>
              <button
                type="submit"
                className="hover:text-red transition-colors cursor-pointer focus-visible:outline-2 focus-visible:outline-gold focus-visible:outline-offset-2 rounded"
              >
                Sign out
              </button>
            </form>
          </div>
        </div>
      </aside>

      {/* Small Screens Header Switcher */}
      <header className="md:hidden sticky top-0 z-30 border-b border-line bg-surface/95 backdrop-blur-md px-4 py-3">
        <div className="flex items-center justify-between">
          <div className="flex items-center gap-2.5">
            <Link
              href="/admin"
              className="flex items-baseline gap-2 focus-visible:outline-2 focus-visible:outline-gold"
            >
              <span className="font-display text-lg font-black uppercase text-gold tracking-wider">
                J.A.R.V.I.S.
              </span>
              <span className="text-[10px] font-mono text-mute">
                {userName}
              </span>
            </Link>
            <Link
              href="/admin/settings"
              className="flex items-center gap-1.5 text-[10px] font-mono text-arc ml-1"
            >
              <ArcRing size="sm" />
              <span>{configuredKeysCount}/3</span>
            </Link>
          </div>

          <div className="flex items-center gap-2">
            <Link
              href="/"
              target="_blank"
              rel="noreferrer"
              className="text-[11px] font-mono text-mute hover:text-ink px-1.5 py-0.5 focus-visible:outline-2 focus-visible:outline-gold"
            >
              Site ↗
            </Link>
            <form action={logoutAction}>
              <button
                type="submit"
                className="text-[11px] font-mono text-mute hover:text-red px-1.5 py-0.5 cursor-pointer focus-visible:outline-2 focus-visible:outline-gold"
              >
                Sign out
              </button>
            </form>
            <button
              type="button"
              onClick={() => setMobileOpen(!mobileOpen)}
              className="ml-1 rounded border border-line px-2 py-1 text-xs font-mono text-gold hover:bg-surface/80 focus-visible:outline-2 focus-visible:outline-gold"
              aria-expanded={mobileOpen}
              aria-label="Toggle navigation switcher"
            >
              {mobileOpen ? "Close" : "Menu"}
            </button>
          </div>
        </div>

        {/* Collapsible Mobile Switcher */}
        {mobileOpen && (
          <div className="mt-3 pt-3 border-t border-line/60 grid grid-cols-2 gap-4 pb-2">
            {navGroups.map((grp) => (
              <div key={grp.group} className="space-y-1">
                <p className="text-[10px] font-mono font-bold tracking-widest text-mute/80 uppercase px-2 mb-1">
                  {grp.group}
                </p>
                {grp.links.map((link) => {
                  const active = isLinkActive(link.href);
                  return (
                    <Link
                      key={link.href}
                      href={link.href}
                      onClick={() => setMobileOpen(false)}
                      className={cn(
                        "block px-2.5 py-1.5 text-xs font-mono transition-colors border-l-2 focus-visible:outline-2 focus-visible:outline-gold",
                        active
                          ? "border-gold text-gold font-bold bg-surface/50"
                          : "border-transparent text-mute hover:text-ink hover:bg-surface/30",
                      )}
                    >
                      {link.label}
                    </Link>
                  );
                })}
              </div>
            ))}
          </div>
        )}
      </header>

      {/* Main Content Viewport */}
      <div className="md:pl-64 min-h-screen flex flex-col">
        <main className="w-full max-w-6xl mx-auto px-4 py-6 sm:px-6 sm:py-8 lg:px-8 flex-1">
          {children}
        </main>
      </div>
    </div>
  );
}
