/**
 * @file page.tsx
 * @description Server Component route for `/admin/habits` (Habit Studio).
 *              Enforces admin authentication, preloads active habits with IST weekly matrix
 *              and 90-day heatmap on the server, and renders `HabitsDashboard`.
 *
 * @responsibilities
 * - Enforce admin authentication via `requireAdminSession()`.
 * - Load `getHabitsStudioData()` on the server.
 * - Render `HabitsDashboard` client studio.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/life-os/habits-service.ts: getHabitsStudioData
 * - src/components/admin/life-os/habits-dashboard.tsx: HabitsDashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/habits)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { HabitsDashboard } from "@/components/admin/life-os/habits-dashboard";
import { requireAdminSession } from "@/server/auth/session";
import {
  getHabitsStudioData,
  type HabitsStudioPayload,
} from "@/server/jarvis/life-os/habits-service";

export const metadata = {
  title: "Habits | JARVIS Life OS",
};

export default async function AdminHabitsPage() {
  await requireAdminSession();

  let initialData: HabitsStudioPayload | null = null;
  let loadError: string | null = null;

  try {
    initialData = await getHabitsStudioData();
  } catch (err) {
    loadError =
      err instanceof Error ? err.message : "Failed to load Habit Studio.";
  }

  if (loadError || !initialData) {
    return (
      <div className="rounded-lg border border-red/40 bg-red/10 p-6 text-red">
        <h2 className="font-display text-xl font-bold uppercase mb-2">
          Failed to load Habit Studio
        </h2>
        <p className="text-sm">{loadError ?? "Habit data unavailable."}</p>
      </div>
    );
  }

  return <HabitsDashboard initialData={initialData} />;
}
