"use client";

import { Suspense } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { ArrowLeft, ShieldCheck } from "lucide-react";

import { TestWindowLogin } from "@/components/auth/test-window";
import { LoginForm } from "@/components/admin/login-form";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

const ERROR_MESSAGES: Record<string, string> = {
  unauthorized_email:
    "Access denied. This Google account is not authorized for owner access.",
  oauth_state_invalid:
    "Sign-in session expired. Please continue with Google again.",
  oauth_failed: "Google authentication failed. Please try again.",
  password_required:
    "This dev server signs in with the admin email and password.",
};

interface OwnerLoginProps {
  variant: "admin" | "jarvis";
  passwordLogin: boolean;
  testLogin?: boolean;
}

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

function OwnerLoginContent({
  variant,
  passwordLogin,
  testLogin,
}: OwnerLoginProps) {
  const searchParams = useSearchParams();
  const error = searchParams.get("error");
  const errorMessage = error
    ? (ERROR_MESSAGES[error] ?? "Authentication failed. Please try again.")
    : null;
  const isAdmin = variant === "admin";

  return (
    <div className="flex min-h-screen flex-col items-center justify-center bg-cd-bg px-4 py-12 text-cd-text">
      <div className="w-full max-w-md space-y-6">
        <div className="space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-mono text-3xs font-bold tracking-eyebrow text-cd-faint uppercase">
              {isAdmin ? "Divyesh · Command Deck" : "JARVIS · Personal AI OS"}
            </span>
            <Badge dot tone="signal">
              {testLogin
                ? "Test workspace"
                : passwordLogin
                  ? "Admin password"
                  : "Google SSO"}
            </Badge>
          </div>
          <h1 className="font-serif-editorial text-4xl tracking-tight text-cd-text">
            {isAdmin ? "Portfolio & JARVIS Access" : "Sign in to JARVIS"}
          </h1>
          <p className="text-sm text-cd-muted">
            {testLogin
              ? "Use the test email and password configured for this isolated workspace."
              : passwordLogin
                ? "Sign in with the admin email and password for this dev server."
                : isAdmin
                  ? "Sign in once with your authorized Google account to manage portfolio content and launch JARVIS OS seamlessly."
                  : "Continue with your authorized Google account. Signing in once shares your session with Portfolio Admin."}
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
                {testLogin
                  ? "Test data only"
                  : passwordLogin
                    ? "Owner credentials only"
                    : isAdmin
                      ? "Single Sign-On across domains"
                      : "Authorized Owner Session"}
              </p>
              <p className="text-cd-muted">
                {testLogin
                  ? "Sessions last one hour. Google and external integrations are disconnected."
                  : passwordLogin
                    ? "Google sign-in is off here. Only the configured admin email and password can open this session."
                    : isAdmin
                      ? "Authenticating here automatically unlocks both Portfolio Admin and JARVIS without signing in twice."
                      : "Only the configured Google owner account can access JARVIS."}
              </p>
            </div>
          </div>

          {passwordLogin ? (
            <LoginForm redirectTo={isAdmin ? "/admin" : "/today"} />
          ) : (
            <Button variant="primary" size="lg" className="w-full" asChild>
              <a
                href={
                  isAdmin
                    ? "/api/auth/google/login?next=/admin"
                    : "/api/auth/google/login?next=/today"
                }
                className="no-underline"
              >
                <GoogleMark />
                <span>Continue with Google</span>
              </a>
            </Button>
          )}
          {!isAdmin && !passwordLogin ? <TestWindowLogin /> : null}
        </div>

        {isAdmin ? (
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
        ) : null}
      </div>
    </div>
  );
}

function LoginFallback({ label }: { label: string }) {
  return (
    <div className="flex min-h-screen items-center justify-center bg-cd-bg px-4 text-cd-muted">
      <span className="font-mono text-xs tracking-label uppercase">
        {label}
      </span>
    </div>
  );
}

export function OwnerLogin(props: OwnerLoginProps) {
  return (
    <Suspense
      fallback={
        <LoginFallback
          label={
            props.variant === "admin"
              ? "Loading Command Deck…"
              : "Loading JARVIS…"
          }
        />
      }
    >
      <OwnerLoginContent {...props} />
    </Suspense>
  );
}
