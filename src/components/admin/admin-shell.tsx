/**
 * @file admin-shell.tsx
 * @description Command Deck outer shell for `/admin/**` featuring a persistent
 *              240px monochrome sidebar, mobile header drawer, JARVIS SSO launcher,
 *              and working session sign-out.
 */

"use client";

import { useState } from "react";
import Link from "next/link";
import { usePathname } from "next/navigation";
import {
  ArrowUpRight,
  Briefcase,
  Cpu,
  FileText,
  FolderKanban,
  Globe,
  LayoutDashboard,
  Menu,
  Sparkles,
  X,
} from "lucide-react";
import { LogoutButton } from "@/components/admin/logout-button";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";

export interface AdminUserSummary {
  name: string;
  email: string;
}

interface AdminShellProps {
  jarvisUrl: string;
  user: AdminUserSummary | null;
  children: React.ReactNode;
}

const CMS_NAV_ITEMS = [
  {
    href: "/admin",
    label: "Overview",
    icon: LayoutDashboard,
    exact: true,
  },
  {
    href: "/admin/projects",
    label: "Projects",
    icon: FolderKanban,
    exact: false,
  },
  {
    href: "/admin/experience",
    label: "Experience",
    icon: Briefcase,
    exact: false,
  },
  {
    href: "/admin/skills",
    label: "Skills",
    icon: Cpu,
    exact: false,
  },
  {
    href: "/admin/resume",
    label: "Resume",
    icon: FileText,
    exact: false,
  },
] as const;

function NavLinks({
  pathname,
  onNavigate,
}: {
  pathname: string;
  onNavigate?: () => void;
}) {
  return (
    <nav aria-label="Admin navigation" className="space-y-1">
      {CMS_NAV_ITEMS.map((item) => {
        const Icon = item.icon;
        const active = item.exact
          ? pathname === item.href
          : pathname === item.href || pathname.startsWith(`${item.href}/`);
        return (
          <Link
            key={item.href}
            href={item.href}
            onClick={onNavigate}
            aria-current={active ? "page" : undefined}
            className={cn(
              "flex items-center gap-2.5 rounded-lg border px-3 py-2 text-compact font-medium no-underline transition-colors",
              active
                ? "border-cd-line-strong bg-cd-surface-2 text-cd-text"
                : "border-transparent text-cd-muted hover:bg-cd-surface-2/60 hover:text-cd-text",
            )}
          >
            <Icon className="size-4 shrink-0" aria-hidden="true" />
            <span>{item.label}</span>
          </Link>
        );
      })}
    </nav>
  );
}

export function AdminShell({ jarvisUrl, user, children }: AdminShellProps) {
  const pathname = usePathname();
  const [mobileOpen, setMobileOpen] = useState(false);

  if (pathname === "/admin/login") {
    return (
      <div className="admin-command-deck min-h-screen bg-cd-bg text-cd-text">
        {children}
      </div>
    );
  }

  return (
    <div className="admin-command-deck flex min-h-screen flex-col bg-cd-bg text-cd-text lg:flex-row">
      {/* Mobile Header */}
      <header className="sticky top-0 z-30 flex h-14 items-center justify-between border-b border-cd-line bg-cd-surface/95 px-4 backdrop-blur-sm lg:hidden">
        <div className="flex items-center gap-2.5">
          <button
            type="button"
            aria-label={mobileOpen ? "Close menu" : "Open menu"}
            aria-expanded={mobileOpen}
            onClick={() => setMobileOpen((prev) => !prev)}
            className="inline-flex size-9 items-center justify-center rounded-lg border border-cd-line bg-cd-surface-2 text-cd-text"
          >
            {mobileOpen ? (
              <X className="size-4" aria-hidden="true" />
            ) : (
              <Menu className="size-4" aria-hidden="true" />
            )}
          </button>
          <div>
            <p className="font-mono text-3xs tracking-eyebrow text-cd-faint uppercase">
              Command Deck
            </p>
            <p className="text-sm font-semibold text-cd-text">
              Portfolio Admin
            </p>
          </div>
        </div>

        <Button variant="primary" size="sm" asChild>
          <a href={jarvisUrl} className="no-underline">
            <Sparkles className="size-3.5" aria-hidden="true" />
            <span>JARVIS</span>
            <ArrowUpRight className="size-3.5" aria-hidden="true" />
          </a>
        </Button>
      </header>

      {/* Mobile Drawer */}
      {mobileOpen ? (
        <div className="border-b border-cd-line bg-cd-surface p-4 lg:hidden">
          <NavLinks
            pathname={pathname}
            onNavigate={() => setMobileOpen(false)}
          />
          <div className="mt-4 flex flex-col gap-2 border-t border-cd-line pt-4">
            <a
              href={jarvisUrl}
              className="flex items-center justify-between rounded-lg border border-cd-line-strong bg-cd-surface-2 px-3 py-2 text-compact font-medium text-cd-text no-underline"
            >
              <span className="flex items-center gap-2">
                <Sparkles className="size-4" aria-hidden="true" />
                Open JARVIS OS
              </span>
              <ArrowUpRight className="size-4" aria-hidden="true" />
            </a>
            <Link
              href="/"
              target="_blank"
              className="flex items-center justify-between rounded-lg border border-cd-line px-3 py-2 text-compact text-cd-muted no-underline hover:text-cd-text"
            >
              <span className="flex items-center gap-2">
                <Globe className="size-4" aria-hidden="true" />
                View Live Portfolio
              </span>
              <ArrowUpRight className="size-4" aria-hidden="true" />
            </Link>
            <LogoutButton redirectTo="/admin/login" className="w-full" />
          </div>
        </div>
      ) : null}

      {/* Desktop Sidebar */}
      <aside className="hidden w-60 shrink-0 flex-col justify-between border-r border-cd-line bg-cd-surface lg:sticky lg:top-0 lg:flex lg:h-screen">
        <div className="space-y-6 p-4">
          <div className="space-y-2 border-b border-cd-line pb-4">
            <div className="flex items-center justify-between">
              <span className="font-mono text-3xs font-bold tracking-eyebrow text-cd-faint uppercase">
                Command Deck
              </span>
              <Badge dot tone="ok">
                Live
              </Badge>
            </div>
            <Link
              href="/admin"
              className="block text-base font-semibold tracking-tight text-cd-text no-underline"
            >
              Divyesh · Portfolio
            </Link>
          </div>

          <div className="space-y-2">
            <p className="px-3 font-mono text-3xs font-bold tracking-eyebrow text-cd-faint uppercase">
              Portfolio CMS
            </p>
            <NavLinks pathname={pathname} />
          </div>

          <div className="space-y-2 border-t border-cd-line pt-4">
            <p className="px-3 font-mono text-3xs font-bold tracking-eyebrow text-cd-faint uppercase">
              Connected Systems
            </p>
            <a
              href={jarvisUrl}
              className="flex items-center justify-between rounded-lg border border-cd-line-strong bg-cd-btn-bg px-3 py-2 text-compact font-medium text-cd-btn-ink no-underline transition-colors hover:bg-white"
            >
              <span className="flex items-center gap-2">
                <Sparkles className="size-4 shrink-0" aria-hidden="true" />
                <span>Open JARVIS OS</span>
              </span>
              <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
            </a>
            <Link
              href="/"
              target="_blank"
              className="flex items-center justify-between rounded-lg border border-cd-line px-3 py-2 text-compact text-cd-muted no-underline transition-colors hover:border-cd-line-strong hover:bg-cd-surface-2 hover:text-cd-text"
            >
              <span className="flex items-center gap-2">
                <Globe className="size-4 shrink-0" aria-hidden="true" />
                <span>View Portfolio</span>
              </span>
              <ArrowUpRight className="size-4 shrink-0" aria-hidden="true" />
            </Link>
          </div>
        </div>

        <div className="space-y-3 border-t border-cd-line p-4">
          <div className="rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2.5">
            <div className="flex items-center justify-between gap-2">
              <span className="truncate text-xs font-medium text-cd-text">
                {user?.name || "Owner"}
              </span>
              <span className="font-mono text-4xs tracking-label text-cd-faint uppercase">
                SSO
              </span>
            </div>
            <p className="mt-0.5 truncate font-mono text-2xs text-cd-muted">
              {user?.email || "Google OAuth Session"}
            </p>
          </div>
          <LogoutButton redirectTo="/admin/login" className="w-full" />
        </div>
      </aside>

      {/* Main Content */}
      <main className="min-w-0 flex-1">
        <div className="mx-auto w-full max-w-deck px-4 py-6 sm:px-6 lg:p-8">
          {children}
        </div>
      </main>
    </div>
  );
}
