/**
 * @file layout.tsx
 * @description Non-blocking shell layout for authenticated admin dashboard routes.
 *              Renders AdminShell immediately so navigation stays instant and loading.tsx
 *              covers only the page slot, while session identity streams in via Suspense
 *              (cookie reads deferred with navigation() in getSessionFromCookies).
 *
 * @responsibilities
 * - Render AdminShell immediately without awaiting database key queries.
 * - Resolve admin session identity inside Suspense (redirecting to /admin/login if absent).
 *
 * @dependencies
 * - react: Suspense, cache
 * - next/navigation: redirect
 * - src/components/admin/admin-shell.tsx
 * - src/server/auth/session.ts
 *
 * @usedBy
 * - Next.js App Router (/admin/*)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { cache, Suspense } from "react";
import { redirect } from "next/navigation";

import { AdminShell } from "@/components/admin/admin-shell";
import { getSessionForAppRender } from "@/server/auth/session";

const getCachedSession = cache(getSessionForAppRender);

async function AdminSessionIdentity() {
  const session = await getCachedSession();

  if (!session) {
    redirect("/admin/login");
  }

  return <>{session.name}</>;
}

export default function AdminDashboardLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <AdminShell
      userNameSlot={
        <Suspense fallback={<span>Command Deck</span>}>
          <AdminSessionIdentity />
        </Suspense>
      }
    >
      {children}
    </AdminShell>
  );
}
