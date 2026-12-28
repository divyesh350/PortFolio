/**
 * @file logout-button.tsx
 * @description Client sign-out trigger calling `POST /api/auth/logout` with JSON
 *              negotiation and redirecting to the target login screen.
 */

"use client";

import { useState } from "react";
import { LogOut } from "lucide-react";
import { Button } from "@/components/ui/button";
import { cn } from "@/lib/cn";
import { resetJarvisClientState } from "@/lib/jarvis/client-reset";

interface LogoutButtonProps {
  redirectTo?: string;
  className?: string;
  compact?: boolean;
}

export function LogoutButton({
  redirectTo = "/admin/login",
  className,
  compact = false,
}: LogoutButtonProps) {
  const [isPending, setIsPending] = useState(false);

  async function handleLogout() {
    if (isPending) return;
    setIsPending(true);
    try {
      await fetch("/api/auth/logout", {
        method: "POST",
        headers: { Accept: "application/json" },
      });
    } finally {
      resetJarvisClientState();
      window.location.assign(redirectTo);
    }
  }

  return (
    <Button
      type="button"
      variant="ghost"
      size={compact ? "sm" : "default"}
      onClick={handleLogout}
      disabled={isPending}
      className={cn(
        "justify-start text-cd-muted hover:text-cd-text",
        className,
      )}
    >
      <LogOut className="size-3.5 shrink-0" aria-hidden="true" />
      <span>{isPending ? "Signing out…" : "Sign out"}</span>
    </Button>
  );
}
