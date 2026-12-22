/**
 * @file owner-login-page.tsx
 * @description Server login shell: host-aware SSO vs password inside Suspense for Cache Components prerender.
 */

import { Suspense } from "react";
import { headers } from "next/headers";

import { OwnerLogin } from "@/components/auth/owner-login";
import { prefersLocalPasswordLogin } from "@/lib/local-dev-host";

interface OwnerLoginPageProps {
  variant: "admin" | "jarvis";
}

function LoginHostFallback({ variant }: OwnerLoginPageProps) {
  const label =
    variant === "admin" ? "Loading Command Deck…" : "Loading JARVIS…";
  return (
    <div className="flex min-h-screen items-center justify-center bg-cd-bg px-4 text-cd-muted">
      <span className="font-mono text-xs tracking-label uppercase">
        {label}
      </span>
    </div>
  );
}

async function OwnerLoginWithHost({ variant }: OwnerLoginPageProps) {
  const reqHeaders = await headers();
  const testLogin = process.env.ISOLATED_QA_STACK === "true";
  const host =
    reqHeaders.get("x-forwarded-host") || reqHeaders.get("host") || "";

  return (
    <OwnerLogin
      variant={variant}
      testLogin={testLogin}
      passwordLogin={testLogin || prefersLocalPasswordLogin(host)}
    />
  );
}

export function OwnerLoginPage({ variant }: OwnerLoginPageProps) {
  return (
    <Suspense fallback={<LoginHostFallback variant={variant} />}>
      <OwnerLoginWithHost variant={variant} />
    </Suspense>
  );
}
