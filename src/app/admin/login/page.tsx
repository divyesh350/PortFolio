export const instant = false;

import { redirect } from "next/navigation";

import { LoginForm } from "@/components/admin/login-form";
import { getSessionFromCookies } from "@/server/auth/session";

export default async function AdminLoginPage() {
  const session = await getSessionFromCookies();

  if (session) {
    redirect("/admin");
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-bg px-4 text-ink sm:px-6">
      <div className="w-full max-w-lg space-y-6">
        <div className="border-b border-line pb-4">
          <p className="text-xs font-mono font-bold uppercase tracking-wider text-arc">
            Security Gateway
          </p>
          <h1 className="mt-1 font-display text-3xl font-black uppercase text-gold">
            Admin Sign In
          </h1>
          <p className="mt-1.5 text-sm text-mute">
            Authenticate to manage portfolio CMS content and JARVIS autonomous operations.
          </p>
        </div>
        <LoginForm />
      </div>
    </div>
  );
}