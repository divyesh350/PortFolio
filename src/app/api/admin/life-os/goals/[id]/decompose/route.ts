/**
 * @file route.ts
 * @description Goal Architect endpoint (`/api/admin/life-os/goals/[id]/decompose`).
 *              Loads the goal, calls `decomposeGoal`, and returns the queued proposal card.
 *
 * @responsibilities
 * - Enforce `requireAdminSession()`.
 * - Verify the target goal exists (404 otherwise).
 * - Delegate to `decomposeGoal` from goal-architect.ts.
 * - Return the queued proposal summary and card; no ids in visible output.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-service.ts: getLifeOsGoalById
 * - src/server/jarvis/life-os/goal-architect.ts: decomposeGoal
 *
 * @usedBy
 * - src/components/admin/life-os/goal-detail-drawer.tsx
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
import { getLifeOsGoalById } from "@/server/jarvis/life-os/life-os-service";
import { decomposeGoal } from "@/server/jarvis/life-os/goal-architect";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const goal = await getLifeOsGoalById(id);
    if (!goal) {
      return jsonNoStore({ error: "Goal not found." }, 404);
    }

    const result = await decomposeGoal({
      id: goal.id,
      title: goal.title,
      note: goal.note ?? null,
      horizon: goal.horizon,
      goalType: goal.goalType,
      areaId: goal.areaId ?? null,
    });

    if (!result.ok) {
      return jsonNoStore({ error: result.error }, 422);
    }

    return jsonNoStore({
      queued: true,
      summary: result.summary,
      card: result.card,
      projectCount: result.blueprint?.projects.length ?? 0,
      taskCount: result.blueprint?.tasks.length ?? 0,
      habitCount: result.blueprint?.habits.length ?? 0,
    });
  } catch (err) {
    return handleLifeOsError(
      err,
      "POST /api/admin/life-os/goals/[id]/decompose",
    );
  }
}
