/**
 * @file page.tsx
 * @description Admin sign-in page with static shell, Suspense-wrapped session
 *              redirect, unified Google OAuth SSO, optional runtime-gated legacy
 *              password fallback, and SaaS Coming Soon waitlist capture.
 */

import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { connection } from "next/server";
import { LoginForm } from "@/components/admin/login-form";
import { ArcRing } from "@/components/admin/arc-ring";
import { SaasComingSoonDialog } from "@/components/admin/SaasComingSoonDialog";
import { getPrisma } from "@/server/db/prisma";
import { getSessionForAppRender } from "@/server/auth/session";
import {
  verifyWaitlistContextCookie,
  WAITLIST_CONTEXT_COOKIE,
} from "@/server/auth/user-service";

async function LoginSessionRedirect() {
  const session = await getSessionForAppRender();

  if (session) {
    if (session.onboardingComplete === false) {
      redirect("/admin/onboarding");
    }
    redirect("/admin");
  }

  return null;
}

interface AdminLoginPageProps {
  searchParams: Promise<{ notice?: string; error?: string }>;
}

async function LoginErrorBanner({
  searchParams,
}: {
  searchParams: AdminLoginPageProps["searchParams"];
}) {
  const params = await searchParams;
  const errorMessage = params.error
    ? (ERROR_MESSAGES[params.error] ??
      "Authentication failed. Please try again.")
    : null;

  if (!errorMessage) {
    return null;
  }

  return (
    <div
      role="alert"
      className="border border-cd-bad/40 bg-cd-bad/10 px-3.5 py-2.5 font-mono text-xs text-cd-bad"
    >
      {errorMessage}
    </div>
  );
}

async function WaitlistNoticeSection({
  searchParams,
}: {
  searchParams: AdminLoginPageProps["searchParams"];
}) {
  const { notice } = await searchParams;
  if (notice !== "saas_coming_soon") {
    return null;
  }

  const cookieStore = await cookies();
  const token = cookieStore.get(WAITLIST_CONTEXT_COOKIE)?.value;
  if (!token) {
    return (
      <div className="border border-cd-line bg-cd-surface-2 px-3.5 py-2.5 font-mono text-xs text-cd-muted">
        JARVIS SaaS early-access preview expired. Sign in with Google again to
        reserve launch access.
      </div>
    );
  }

  const ctx = await verifyWaitlistContextCookie(token);
  if (!ctx) {
    return (
      <div className="border border-cd-line bg-cd-surface-2 px-3.5 py-2.5 font-mono text-xs text-cd-muted">
        Waitlist verification expired. Sign in with Google again to confirm your
        spot.
      </div>
    );
  }

  const user = await getPrisma()
    .user.findUnique({
      where: { id: ctx.userId },
      select: { saasWaitlistOptInAt: true },
    })
    .catch(() => null);

  return (
    <SaasComingSoonDialog
      email={ctx.email}
      name={ctx.name}
      avatarUrl={ctx.avatarUrl}
      alreadyOptedIn={Boolean(user?.saasWaitlistOptInAt)}
    />
  );
}

async function LegacyPasswordSection() {
  await connection();
  if (process.env.ENABLE_LEGACY_PASSWORD_LOGIN !== "true") {
    return null;
  }

  return (
    <div className="border-t border-cd-line pt-5">
      <p className="mb-3 font-mono text-3xs tracking-widest text-cd-muted uppercase">
        Legacy Password Fallback
      </p>
      <LoginForm />
    </div>
  );
}

const ERROR_MESSAGES: Record<string, string> = {
  oauth_cancelled: "Google sign-in was cancelled or state verification failed.",
  google_not_configured:
    "Google OAuth credentials are not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
  oauth_token_failed: "Failed to exchange Google OAuth authorization code.",
  userinfo_failed: "Unable to fetch verified Google profile.",
  email_not_verified: "Your Google account email must be verified to sign in.",
  account_suspended:
    "This account is suspended. Contact the workspace administrator.",
  forbidden_scope:
    "Blocked disallowed Gmail sending scope. Only draft-safe permissions are permitted.",
};

export default function AdminLoginPage({ searchParams }: AdminLoginPageProps) {
  return (
    <div className="admin-command-deck flex min-h-svh items-center justify-center bg-cd-bg px-4 text-cd-text sm:px-6">
      <Suspense fallback={null}>
        <LoginSessionRedirect />
      </Suspense>
      <div className="w-full max-w-md space-y-6">
        <div className="space-y-6 rounded-lg border border-cd-line bg-cd-surface p-6 sm:p-8">
          <div className="flex items-center justify-between border-b border-cd-line pb-4">
            <p className="font-mono text-3xs font-bold tracking-widest text-cd-muted uppercase">
              Security Gateway
            </p>
            <ArcRing size="md" />
          </div>

          <div>
            <h1 className="font-display text-3xl font-black tracking-wider text-cd-text uppercase">
              Admin Sign In
            </h1>
            <p className="mt-2 text-xs/relaxed text-cd-muted sm:text-sm">
              Authenticate with Google SSO to manage portfolio CMS content,
              Workspace integrations, and JARVIS autonomous operations.
            </p>
          </div>

          <Suspense fallback={null}>
            <LoginErrorBanner searchParams={searchParams} />
          </Suspense>

          <a
            href="/api/auth/google/login?includeWorkspace=1"
            className="flex min-h-11 w-full items-center justify-center gap-3 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-3 font-mono text-xs font-bold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90"
          >
            Continue with Google
          </a>

          <Suspense fallback={null}>
            <WaitlistNoticeSection searchParams={searchParams} />
          </Suspense>

          <Suspense fallback={null}>
            <LegacyPasswordSection />
          </Suspense>
        </div>
      </div>
    </div>
  );
}
