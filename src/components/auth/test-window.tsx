"use client";

import { useEffect, useState } from "react";
import { LoginForm } from "@/components/admin/login-form";

export function TestWindowLogin() {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    const check = async () => {
      try {
        const response = await fetch("/api/auth/test/status", {
          cache: "no-store",
          signal: controller.signal,
        });
        setOpen(response.ok && (await response.json()).enabled === true);
      } catch {
        setOpen(false);
      }
    };
    void check();
    window.addEventListener("focus", check);
    return () => {
      controller.abort();
      window.removeEventListener("focus", check);
    };
  }, []);
  if (!open) return null;
  return (
    <details className="border-t border-cd-line pt-4">
      <summary className="cursor-pointer text-sm">Sign in as a tester</summary>
      <p className="my-3 text-xs text-cd-muted">
        Candidate profile testing only. Use synthetic data. Your session lasts
        up to one hour.
      </p>
      <LoginForm testWindow redirectTo="/browser/test" />
    </details>
  );
}
