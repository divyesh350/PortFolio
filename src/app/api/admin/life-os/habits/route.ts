/**
 * @file route.ts
 * @description Collection handler for Life OS Habits (`/api/admin/life-os/habits`).
 *
 * @responsibilities
 * - GET: Return active habits with area/goal titles, today completion, streak,
 *        Monday–Sunday Asia/Kolkata matrix, and 90-day consistency heatmap.
 * - POST: Create a `HabitDefinition` row with cadence, short `scheduledDays`,
 *         `targetPerWeek`, `areaId`, and `goalId`.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/habits-service.ts
 *
 * @usedBy
 * - src/components/admin/life-os/habits-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import type { NextRequest } from "next/server";
import {
  handleLifeOsError,
  jsonNoStore,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";
import {
  createLifeOsHabit,
  getHabitsStudioData,
} from "@/server/jarvis/life-os/habits-service";

export async function GET() {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const data = await getHabitsStudioData();
    return jsonNoStore(data);
  } catch (err) {
    return handleLifeOsError(err, "GET /api/admin/life-os/habits");
  }
}

export async function POST(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const body = await req.json().catch(() => null);
    const habit = await createLifeOsHabit(body);
    const studio = await getHabitsStudioData();
    return jsonNoStore({ habit, studio }, 201);
  } catch (err) {
    return handleLifeOsError(err, "POST /api/admin/life-os/habits");
  }
}
