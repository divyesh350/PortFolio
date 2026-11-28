/**
 * @file page.tsx
 * @description Server Component route for `/admin/workspace` under the authenticated
 *              dashboard group (`AdminShell`). Enforces session authentication and renders
 *              the `WorkspaceDashboard` client island.
 *
 * @responsibilities
 * - Enforce admin authentication via `requireAdminSession()`.
 * - Render `WorkspaceDashboard` client container.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/components/admin/life-os/workspace-dashboard.tsx: WorkspaceDashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/workspace)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { WorkspaceDashboard } from "@/components/admin/life-os/workspace-dashboard";
import { requireAdminSession } from "@/server/auth/session";

export const metadata = {
  title: "Workspace | JARVIS Life OS",
};

export default async function AdminWorkspacePage() {
  await requireAdminSession();
  return <WorkspaceDashboard />;
}
