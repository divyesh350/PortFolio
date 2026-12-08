/**
 * @file page.tsx
 * @description Admin sign-in page with unified Google OAuth SSO, optional legacy
 *              password fallback, and SaaS Coming Soon waitlist capture.
 */

import { Suspense } from "react";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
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

async function WaitlistNoticeSection({ notice }: { notice?: string }) {
  if (notice !== "saas_coming_soon") {
    return null;
  }

  const cookieStore = await cookies();
  const token = cookieStore.get(WAITLIST_CONTEXT_COOKIE)?.value;
  if (!token) {
    return null;
  }

  const ctx = await verifyWaitlistContextCookie(token);
  if (!ctx) {
    return null;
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

const ERROR_MESSAGES: Record<string, string> = {
  oauth_cancelled: "Google sign-in was cancelled or state verification failed.",
  google_not_configured:
    "Google OAuth credentials are not configured yet. Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET.",
  oauth_token_failed: "Failed to exchange Google OAuth authorization code.",
  userinfo_failed: "Unable to fetch verified Google profile.",
  email_not_verified: "Your Google account email must be verified to sign in.",
};

export default async function AdminLoginPage({
  searchParams,
}: AdminLoginPageProps) {
  const params = await searchParams;
  const legacyEnabled = process.env.ENABLE_LEGACY_PASSWORD_LOGIN === "true";
  const errorMessage = params.error
    ? (ERROR_MESSAGES[params.error] ??
      "Authentication failed. Please try again.")
    : null;

  return (
    <div className="admin-command-deck flex min-h-svh items-center justify-center bg-bg px-4 text-ink sm:px-6">
      <Suspense fallback={null}>
        <LoginSessionRedirect />
      </Suspense>
      <div className="w-full max-w-md space-y-6">
        <div className="space-y-6 rounded-lg border border-line bg-surface/75 p-6 sm:p-8">
          <div className="flex items-center justify-between border-b border-line pb-4">
            <p className="font-mono text-3xs font-bold tracking-widest text-cd-muted uppercase">
              Security Gateway
            </p>
            <ArcRing size="md" />
          </div>

          <div>
            <h1 className="font-display text-3xl font-black tracking-wider text-ink uppercase">
              Admin Sign In
            </h1>
            <p className="mt-2 text-xs/relaxed text-mute sm:text-sm">
              Authenticate with Google SSO to manage portfolio CMS content,
              Workspace integrations, and JARVIS autonomous operations.
            </p>
          </div>

          {errorMessage ? (
            <div className="border border-line bg-bg/60 px-3.5 py-2.5 font-mono text-xs text-ink">
              {errorMessage}
            </div>
          ) : null}

          <a
            href="/api/auth/google/login?includeWorkspace=1"
            className="flex w-full items-center justify-center gap-3 rounded-sm border border-ink bg-ink px-4 py-3 font-mono text-xs font-bold tracking-wider text-bg uppercase transition hover:opacity-90"
          >
            Continue with Google
          </a>

          <Suspense fallback={null}>
            <WaitlistNoticeSection notice={params.notice} />
          </Suspense>

          {legacyEnabled ? (
            <div className="border-t border-line pt-5">
              <p className="mb-3 font-mono text-3xs tracking-widest text-cd-muted uppercase">
                Legacy Password Fallback
              </p>
              <LoginForm />
            </div>
          ) : null}
        </div>
      </div>
    </div>
  );
}
