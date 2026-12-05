/**
 * @file page.tsx
 * @description Server Component route for `/admin/settings/browser-logins`.
 *
 * @dependencies
 * - react: Suspense
 * - src/server/auth/session: requireAdminSession
 * - src/components/admin/settings/browser-logins-dashboard
 *
 * @usedBy
 * - Next.js App Router (`/admin/settings/browser-logins`)
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { Suspense } from "react";
import { requireAdminSession } from "@/server/auth/session";
import { BrowserLoginsDashboard } from "@/components/admin/settings/browser-logins-dashboard";

export const metadata = {
  title: "Browser Portal Logins & Vault | JARVIS Command Deck",
};

async function AuthenticatedBrowserLogins() {
  await requireAdminSession();
  return <BrowserLoginsDashboard />;
}

export default function BrowserLoginsPage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 font-mono text-xs text-mute">
          Loading portal connections...
        </div>
      }
    >
      <AuthenticatedBrowserLogins />
    </Suspense>
  );
}
