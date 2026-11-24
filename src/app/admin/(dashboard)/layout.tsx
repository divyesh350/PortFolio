export const instant = false;

import { redirect } from "next/navigation";

import { AdminShell } from "@/components/admin/admin-shell";
import { getSessionFromCookies } from "@/server/auth/session";
import { getProviderKeyStatus } from "@/server/jarvis/provider-secret-service";

export default async function AdminDashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  const session = await getSessionFromCookies();

  if (!session) {
    redirect("/admin/login");
  }

  const keyStatuses = await getProviderKeyStatus().catch(() => []);
  const configuredKeysCount = keyStatuses.filter(
    (k) => k.source !== "missing",
  ).length;

  return (
    <AdminShell
      userName={session.name}
      configuredKeysCount={configuredKeysCount}
    >
      {children}
    </AdminShell>
  );
}
