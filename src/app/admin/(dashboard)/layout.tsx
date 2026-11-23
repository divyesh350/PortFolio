export const instant = false;

import { redirect } from "next/navigation";

import { AdminShell } from "@/components/admin/admin-shell";
import { getSessionFromCookies } from "@/server/auth/session";

export default async function AdminDashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSessionFromCookies();

  if (!session) {
    redirect("/admin/login");
  }

  return <AdminShell userName={session.name}>{children}</AdminShell>;
}