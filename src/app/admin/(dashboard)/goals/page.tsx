/**
 * @file page.tsx
 * @description Server Component route for `/admin/goals` under the authenticated
 *              dashboard group (`AdminShell`). Only validates admin session and renders
 *              the `GoalsDashboard` client island.
 *
 * @responsibilities
 * - Enforce admin authentication via `requireAdminSession()`.
 * - Render `GoalsDashboard` client container.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/components/admin/life-os/goals-dashboard.tsx: GoalsDashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/goals)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { GoalsDashboard } from "@/components/admin/life-os/goals-dashboard";
import { requireAdminSession } from "@/server/auth/session";

export const metadata = {
  title: "Goals Command | JARVIS Life OS",
};

export default async function AdminGoalsPage() {
  await requireAdminSession();
  return <GoalsDashboard />;
}
