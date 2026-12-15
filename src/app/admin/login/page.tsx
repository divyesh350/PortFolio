/**
 * @file page.tsx
 * @description Portfolio Command Deck login page — Google OAuth SSO only.
 *              Shares the same session cookie across `divyesh.mezudion.com` and `jarvis.mezudion.com`.
 */

"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ShieldCheck } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const ERROR_MESSAGES: Record<string, string> = {
  unauthorized_email:
    "Access denied. This Google account is not authorized for owner access.",
  oauth_state_invalid:
    "Sign-in session expired. Please continue with Google again.",
  oauth_failed: "Google authentication failed. Please try again.",
};

function GoogleMark() {
  return (
    <svg viewBox="0 0 24 24" className="size-4 shrink-0" aria-hidden="true">
      <path
        fill="currentColor"
        d="M21.8 12.2c0-.7-.1-1.4-.2-2H12v3.8h5.5c-.2 1.2-.9 2.3-2 3v2.5h3.2c1.9-1.7 3.1-4.3 3.1-7.3Z"
      />
      <path
        fill="currentColor"
        d="M12 22c2.7 0 5-.9 6.7-2.5l-3.2-2.5c-.9.6-2.1 1-3.5 1-2.7 0-4.9-1.8-5.7-4.2H3v2.6C4.7 19.8 8.1 22 12 22Z"
      />
      <path
        fill="currentColor"
        d="M6.3 13.8c-.2-.6-.3-1.2-.3-1.8s.1-1.2.3-1.8V7.6H3C2.4 8.9 2 10.4 2 12s.4 3.1 1 4.4l3.3-2.6Z"
      />
      <path
        fill="currentColor"
        d="M12 6c1.5 0 2.8.5 3.9 1.5l2.9-2.9C17 2.9 14.7 2 12 2 8.1 2 4.7 4.2 3 7.6l3.3 2.6C7.1 7.8 9.3 6 12 6Z"
      />
    </svg>
  );
}

function AdminLoginContent() {
  const searchParams = useSearchParams();
  const error = searchParams.get("error");
  const errorMessage = error
    ? (ERROR_MESSAGES[error] ?? "Authentication failed. Please try again.")
    : null;

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-cd-bg px-4 py-12 text-cd-text">
      <div className="w-full max-w-md space-y-6">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-mono text-3xs font-bold tracking-eyebrow text-cd-faint uppercase">
              Divyesh · Command Deck
            </span>
            <Badge dot tone="signal">
              Google SSO
            </Badge>
          </div>
          <h1 className="font-serif-editorial text-4xl tracking-tight text-cd-text">
            Portfolio &amp; JARVIS Access
          </h1>
          <p className="text-sm text-cd-muted">
            Sign in once with your authorized Google account to manage portfolio
            content and launch JARVIS OS seamlessly.
          </p>
        </div>

        <div className="space-y-5 rounded-xl border border-cd-line bg-cd-surface p-6">
          {errorMessage ? (
            <div
              role="alert"
              className="rounded-lg border border-cd-bad/40 bg-cd-bad/10 px-3.5 py-2.5 text-xs text-cd-bad"
            >
              {errorMessage}
            </div>
          ) : null}

          <div className="flex items-start gap-3 rounded-lg border border-cd-line bg-cd-bg/60 p-3.5">
            <ShieldCheck
              className="mt-0.5 size-4 shrink-0 text-cd-text"
              aria-hidden="true"
            />
            <div className="space-y-1 text-xs">
              <p className="font-medium text-cd-text">
                Single Sign-On across domains
              </p>
              <p className="text-cd-muted">
                Authenticating here automatically unlocks both Portfolio Admin
                and JARVIS without signing in twice.
              </p>
            </div>
          </div>

          <Button variant="primary" size="lg" className="w-full" asChild>
            <a
              href="/api/auth/google/login?next=/admin"
              className="no-underline"
            >
              <GoogleMark />
              <span>Continue with Google</span>
            </a>
          </Button>
        </div>

        <div className="flex items-center justify-between text-xs text-cd-muted">
          <Link
            href="/"
            className="inline-flex items-center gap-1.5 no-underline transition-colors hover:text-cd-text"
          >
            <ArrowLeft className="size-3.5" aria-hidden="true" />
            <span>Return to Portfolio</span>
          </Link>
          <span className="font-mono text-3xs text-cd-faint uppercase">
            Owner Only
          </span>
        </div>
      </div>
    </div>
  );
}

export default function AdminLoginPage() {
  return (
    <Suspense
      fallback={
        <div className="flex min-h-screen items-center justify-center bg-cd-bg px-4 text-cd-muted">
          <span className="font-mono text-xs tracking-label uppercase">
            Loading Command Deck…
          </span>
        </div>
      }
    >
      <AdminLoginContent />
    </Suspense>
  );
}
