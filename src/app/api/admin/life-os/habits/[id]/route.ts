/**
 * @file route.ts
 * @description Item handler for Life OS Habits (`/api/admin/life-os/habits/[id]`).
 *
 * @responsibilities
 * - PATCH: Update `HabitDefinition` cadence, `scheduledDays`, `targetPerWeek`, `areaId`, `goalId`.
 * - DELETE: Delete a `HabitDefinition` row cleanly.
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
  deleteLifeOsHabit,
  getHabitsStudioData,
  updateLifeOsHabit,
} from "@/server/jarvis/life-os/habits-service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const body = await req.json().catch(() => null);
    const habit = await updateLifeOsHabit(id, body);
    const studio = await getHabitsStudioData();
    return jsonNoStore({ habit, studio });
  } catch (err) {
    return handleLifeOsError(err, "PATCH /api/admin/life-os/habits/[id]");
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    await deleteLifeOsHabit(id);
    const studio = await getHabitsStudioData();
    return jsonNoStore({ success: true, studio });
  } catch (err) {
    return handleLifeOsError(err, "DELETE /api/admin/life-os/habits/[id]");
  }
}
