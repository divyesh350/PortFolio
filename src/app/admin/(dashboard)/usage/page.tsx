/**
 * @file page.tsx
 * @description Server Component route for `/admin/usage` ("Usage & Errors").
 *              Guards access with `requireAdminSession()` inside `<Suspense>` and mounts
 *              the monochrome Command Deck UsageObservabilityDashboard.
 *
 * @responsibilities
 * - Enforce admin authentication via `requireAdminSession()`.
 * - Wrap dynamic session check cleanly inside `<Suspense>` for Next 16 `cacheComponents`.
 * - Render `UsageObservabilityDashboard`.
 *
 * @dependencies
 * - react: Suspense
 * - src/server/auth/session: requireAdminSession
 * - src/components/admin/usage/UsageObservabilityDashboard: UsageObservabilityDashboard
 *
 * @usedBy
 * - Next.js App Router (`/admin/usage`)
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { Suspense } from "react";
import { requireAdminSession } from "@/server/auth/session";
import { UsageObservabilityDashboard } from "@/components/admin/usage/UsageObservabilityDashboard";

export const metadata = {
  title: "Usage & Errors | JARVIS Command Deck",
};

async function AuthenticatedUsageView() {
  await requireAdminSession();
  return <UsageObservabilityDashboard />;
}

export default function AdminUsagePage() {
  return (
    <Suspense
      fallback={
        <div className="p-6 font-mono text-xs text-mute">
          Loading usage telemetry...
        </div>
      }
    >
      <AuthenticatedUsageView />
    </Suspense>
  );
}
