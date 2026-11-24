export const instant = false;

import { redirect } from "next/navigation";
import { LoginForm } from "@/components/admin/login-form";
import { ArcRing } from "@/components/admin/arc-ring";
import { getSessionFromCookies } from "@/server/auth/session";

export default async function AdminLoginPage() {
  const session = await getSessionFromCookies();

  if (session) {
    redirect("/admin");
  }

  return (
    <div className="flex min-h-svh items-center justify-center bg-bg px-4 text-ink sm:px-6">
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
