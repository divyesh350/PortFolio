/**
 * @file page.tsx
 * @description Admin sign-in page with static shell and Suspense-wrapped session redirect.
 *
 * @responsibilities
 * - Render the Security Gateway login form immediately without disabling instant navigation.
 * - Redirect already-authenticated admins to /admin inside Suspense (defense-in-depth alongside proxy.ts).
 *
 * @dependencies
 * - react: Suspense
 * - next/navigation: redirect
 * - src/components/admin/login-form.tsx
 * - src/components/admin/arc-ring.tsx
 * - src/server/auth/session.ts
 *
 * @usedBy
 * - Next.js App Router (/admin/login)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { Suspense } from "react";
import { redirect } from "next/navigation";
import { LoginForm } from "@/components/admin/login-form";
import { ArcRing } from "@/components/admin/arc-ring";
import { getSessionForAppRender } from "@/server/auth/session";

async function LoginSessionRedirect() {
  const session = await getSessionForAppRender();

  if (session) {
    redirect("/admin");
  }

  return null;
}

export default function AdminLoginPage() {
  return (
    <div className="admin-command-deck flex min-h-svh items-center justify-center bg-bg px-4 text-ink sm:px-6">
      <Suspense fallback={null}>
        <LoginSessionRedirect />
      </Suspense>
      <div className="w-full max-w-md space-y-6">
        <div className="rounded-lg border border-line bg-surface/75 p-6 sm:p-8 space-y-6">
          <div className="flex items-center justify-between border-b border-line pb-4">
            <p className="text-[10px] font-mono font-bold uppercase tracking-widest text-gold">
              Security Gateway
            </p>
            <ArcRing size="md" />
          </div>

          <div>
            <h1 className="font-display text-3xl font-black uppercase text-gold tracking-wider">
              Admin Sign In
            </h1>
            <p className="mt-2 text-xs sm:text-sm text-mute leading-relaxed">
              Authenticate to manage portfolio CMS content and JARVIS autonomous
              operations.
            </p>
          </div>

          <LoginForm />
        </div>
      </div>
    </div>
  );
}
