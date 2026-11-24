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

const links = [
  { href: "/admin", label: "Overview" },
  { href: "/admin/projects", label: "Projects" },
  { href: "/admin/experience", label: "Experience" },
  { href: "/admin/skills", label: "Skills" },
  { href: "/admin/jarvis", label: "JARVIS Center" },
  { href: "/admin/jarvis/finance", label: "Finance & Pipeline" },
  { href: "/admin/brain", label: "Brain & LLM" },
];

export function AdminShell({ children, userName }: AdminShellProps) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="border-b border-line px-4 py-4 sm:px-6">
        <div className="mx-auto flex max-w-6xl flex-wrap items-center justify-between gap-4">
          <input type="hidden" value={userName} readOnly aria-hidden />
          <div>
            <p className="font-display text-xl font-black uppercase text-gold">
              Portfolio Admin
            </p>
            <p className="text-sm text-mute">{userName}</p>
          </div>
          <div className="flex items-center gap-3">
            <Link href="/" className="text-sm text-mute hover:text-ink">
              View live site
            </Link>
            <form action={logoutAction}>
              <Button type="submit" variant="ghost" size="sm">
                Sign out
              </Button>
            </form>
          </div>
        </div>
      </header>
      <nav className="border-b border-line px-4 py-3 sm:px-6">
        <div className="mx-auto flex max-w-6xl gap-2 overflow-x-auto sm:gap-4">
          {links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={cn(
                "inline-flex min-h-11 shrink-0 items-center border-b-2 border-transparent px-1 text-sm text-mute hover:text-ink",
                pathname === link.href && "border-red text-ink",
              )}
            >
              {link.label}
            </Link>
          ))}
        </div>
      </nav>
      <main className="mx-auto max-w-6xl px-4 py-8 sm:px-6">{children}</main>
    </div>
  );
}