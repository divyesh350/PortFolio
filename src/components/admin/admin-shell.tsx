/**
 * @file admin-shell.tsx
 * @description Master navigation chrome for the J.A.R.V.I.S. Command Deck.
 *              Renders a fixed desktop left rail and collapsible mobile switcher
 *              without waiting on server database queries; resolves only the single
 *              longest matching active route link and fetches the key count after paint.
 *
 * @responsibilities
 * - Render fixed left rail navigation on desktop with SITE, LIFE OS, and JARVIS groups.
 * - Render collapsible top switcher on small screens without duplicate secondary bars.
 * - Highlight only the single longest matching route link (gold left rule + aria-current="page").
 * - Render live arc ring widget and fetch configured AI key count after paint.
 * - Listen for live key-count updates dispatched from SettingsDashboard.
 * - Enforce visible keyboard focus states and reduced-motion compliance.
 *
 * @dependencies
 * - src/lib/cn.ts
 * - src/components/admin/admin-nav.ts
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

import { useEffect, useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import { logoutAction } from "@/server/actions/auth.actions";
import {
  ADMIN_NAV_GROUPS,
  resolveActiveAdminNavHref,
} from "@/components/admin/admin-nav";
import { ArcRing } from "@/components/admin/arc-ring";
import {
  NotificationBellButton,
  NotificationCenterProvider,
} from "@/components/admin/notifications/notification-center";
import { cn } from "@/lib/cn";
import { QuickCaptureModal } from "@/components/admin/quick-capture-modal";

export const ADMIN_KEYS_UPDATED_EVENT = "jarvis:keys-updated";

interface AdminShellProps {
  children: React.ReactNode;
  userName?: string;
  userNameSlot?: React.ReactNode;
  configuredKeysCount?: number;
}

export function AdminShell({
  children,
  userName,
  userNameSlot,
  configuredKeysCount,
}: AdminShellProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);
  const [quickCaptureOpen, setQuickCaptureOpen] = useState(false);
  const [keysCount, setKeysCount] = useState<number | null>(
    configuredKeysCount ?? null,
  );

  const activeHref = resolveActiveAdminNavHref(pathname);
  const identityNode = userNameSlot ?? userName ?? "Command Deck";
  const keyCountDisplay = keysCount !== null ? String(keysCount) : "—";

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      const isK = event.key.toLowerCase() === "k";
      if (!isK) return;
      if (!(event.metaKey || event.ctrlKey)) return;
      const target = event.target as HTMLElement | null;
      const tag = target?.tagName?.toLowerCase();
      if (tag === "input" || tag === "textarea" || target?.isContentEditable) {
        return;
      }
      event.preventDefault();
      setQuickCaptureOpen(true);
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, []);

  useEffect(() => {
    const handleKeysUpdated = (event: Event) => {
      const custom = event as CustomEvent<{ configuredKeysCount?: number }>;
      if (typeof custom.detail?.configuredKeysCount === "number") {
        setKeysCount(custom.detail.configuredKeysCount);
      }
    };
    window.addEventListener(ADMIN_KEYS_UPDATED_EVENT, handleKeysUpdated);

    if (configuredKeysCount !== undefined) {
      return () => {
        window.removeEventListener(ADMIN_KEYS_UPDATED_EVENT, handleKeysUpdated);
      };
    }

    const controller = new AbortController();
    fetch("/api/admin/keys/count", {
      signal: controller.signal,
      cache: "no-store",
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { configuredKeysCount?: number } | null) => {
        if (typeof data?.configuredKeysCount === "number") {
          setKeysCount(data.configuredKeysCount);
        }
      })
      .catch(() => {
        // Silent fallback on abort or transient network error
      });

    return () => {
      controller.abort();
      window.removeEventListener(ADMIN_KEYS_UPDATED_EVENT, handleKeysUpdated);
    };
  }, [configuredKeysCount]);

  return (
    <NotificationCenterProvider>
      <div className="admin-command-deck min-h-screen bg-bg text-ink">
        {/* Desktop Fixed Left Rail */}
        <aside
          className="hidden md:flex md:w-64 md:fixed md:inset-y-0 md:flex-col md:justify-between overflow-y-auto border-r border-line bg-surface/85 backdrop-blur-md p-6 z-30"
          aria-label="Admin command deck sidebar"
        >
          <div className="space-y-8">
            {/* Rail Brand & Executive Identity */}
            <div className="space-y-1">
              <div className="flex items-center justify-between gap-2">
                <Link
                  href="/admin"
                  className="group block focus-visible:outline-2 focus-visible:outline-gold focus-visible:outline-offset-2 rounded"
                >
                  <p className="font-display text-2xl font-black uppercase text-gold tracking-widest group-hover:text-gold/90 transition-colors">
                    J.A.R.V.I.S.
                  </p>
                </Link>
                <NotificationBellButton />
              </div>
              <div className="text-xs font-mono text-ink-soft tracking-wider min-h-4">
                {identityNode}
              </div>
              <p className="text-[11px] font-mono text-mute pt-1">
                Autonomous Command Deck
              </p>
            </div>

            {/* Grouped Navigation */}
            <nav className="space-y-6" aria-label="Admin sections">
              {ADMIN_NAV_GROUPS.map((grp) => (
                <div key={grp.group} className="space-y-2">
                  <div className="px-3">
                    <p className="text-[10px] font-mono font-bold tracking-widest text-mute/80 uppercase">
                      {grp.group}
                    </p>
                  </div>
                  <div className="space-y-0.5">
                    {grp.links.map((link) => {
                      const active = link.href === activeHref;
                      return (
                        <Link
                          key={link.href}
                          href={link.href}
                          aria-current={active ? "page" : undefined}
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
              <span>arc link · keys {keyCountDisplay}/4</span>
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
                  {identityNode}
                </span>
              </Link>
              <Link
                href="/admin/settings"
                className="flex items-center gap-1.5 text-[10px] font-mono text-arc ml-1"
              >
                <ArcRing size="sm" />
                <span>{keyCountDisplay}/4</span>
              </Link>
            </div>

            <div className="flex items-center gap-2">
              <NotificationBellButton compact />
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
                aria-controls="admin-mobile-nav"
                aria-label="Toggle navigation switcher"
              >
                {mobileOpen ? "Close" : "Menu"}
              </button>
            </div>
          </div>

          {/* Collapsible Mobile Switcher */}
          {mobileOpen && (
            <nav
              id="admin-mobile-nav"
              aria-label="Mobile admin sections"
              className="mt-3 pt-3 border-t border-line/60 grid grid-cols-2 sm:grid-cols-3 gap-4 pb-2"
            >
              {ADMIN_NAV_GROUPS.map((grp) => (
                <div key={grp.group} className="space-y-1">
                  <p className="text-[10px] font-mono font-bold tracking-widest text-mute/80 uppercase px-2 mb-1">
                    {grp.group}
                  </p>
                  {grp.links.map((link) => {
                    const active = link.href === activeHref;
                    return (
                      <Link
                        key={link.href}
                        href={link.href}
                        aria-current={active ? "page" : undefined}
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
            </nav>
          )}
        </header>

        {/* Main Content Viewport */}
        <div className="md:pl-64 min-h-screen flex flex-col">
          <main className="w-full max-w-6xl mx-auto px-4 py-6 sm:px-6 sm:py-8 lg:px-8 flex-1">
            {children}
          </main>
        </div>
      </div>
      <QuickCaptureModal
        open={quickCaptureOpen}
        onOpenChange={setQuickCaptureOpen}
      />
    </NotificationCenterProvider>
  );
}
