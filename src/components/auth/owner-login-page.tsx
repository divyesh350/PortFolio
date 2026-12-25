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
  searchParams?: Promise<{ error?: string | string[] }>;
}

function LoginHostFallback({ variant }: Pick<OwnerLoginPageProps, "variant">) {
  const isAdmin = variant === "admin";
  return (
    <div
      className="flex min-h-screen flex-col items-center justify-center bg-cd-bg px-4 py-12 text-cd-text"
      aria-busy="true"
      role="status"
    >
      <div className="w-full max-w-md space-y-6">
        <div className="space-y-2">
          <h1 className="font-serif-editorial text-4xl tracking-tight text-cd-text">
            {isAdmin ? "Portfolio & JARVIS Access" : "Sign in to JARVIS"}
          </h1>
          <p className="text-sm text-cd-muted">Preparing sign-in</p>
        </div>
        <div className="min-h-64 rounded-xl border border-cd-line bg-cd-surface p-6" />
      </div>
    </div>
  );
}

async function OwnerLoginWithHost({
  variant,
  searchParams,
}: OwnerLoginPageProps) {
  const reqHeaders = await headers();
  const params = searchParams ? await searchParams : {};
  const rawError = params.error;
  const error =
    typeof rawError === "string"
      ? rawError
      : Array.isArray(rawError)
        ? rawError[0]
        : undefined;
  const testLogin = process.env.ISOLATED_QA_STACK === "true";
  const host =
    reqHeaders.get("x-forwarded-host") || reqHeaders.get("host") || "";

  return (
    <OwnerLogin
      variant={variant}
      error={error}
      testLogin={testLogin}
      passwordLogin={testLogin || prefersLocalPasswordLogin(host)}
    />
  );
}

export function OwnerLoginPage({ variant, searchParams }: OwnerLoginPageProps) {
  return (
    <Suspense fallback={<LoginHostFallback variant={variant} />}>
      <OwnerLoginWithHost variant={variant} searchParams={searchParams} />
    </Suspense>
  );
}
