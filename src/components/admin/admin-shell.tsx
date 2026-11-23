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
  { href: "/admin/skills", label: "Skills" },
];

export function AdminShell({ children, userName }: AdminShellProps) {
  const pathname = usePathname();

  return (
    <div className="min-h-screen bg-bg text-ink">
      <header className="border-b border-line px-6 py-4">
        <div className="mx-auto flex max-w-6xl items-center justify-between gap-4">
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
      <nav className="border-b border-line px-6 py-3">
        <div className="mx-auto flex max-w-6xl gap-4">
          {links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              className={cn(
                "text-sm text-mute hover:text-ink",
                pathname === link.href && "text-ink",
              )}
            >
              {link.label}
            </Link>
          ))}
        </div>
      </nav>
      <main className="mx-auto max-w-6xl px-6 py-8">{children}</main>
    </div>
  );
}