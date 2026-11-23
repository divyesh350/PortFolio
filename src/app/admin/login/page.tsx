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
    <div className="flex min-h-screen items-center justify-center bg-bg px-6 text-ink">
      <div className="w-full max-w-lg">
        <h1 className="mb-2 font-display text-3xl font-black uppercase text-gold">
          Admin sign in
        </h1>
        <p className="mb-8 text-sm text-mute">
          Manage projects and skills for the public portfolio.
        </p>
        <LoginForm />
      </div>
    </div>
  );
}