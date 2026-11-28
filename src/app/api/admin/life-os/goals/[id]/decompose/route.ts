/**
 * @file route.ts
 * @description Goal Architect stub endpoint (`/api/admin/life-os/goals/[id]/decompose`).
 *              Verifies admin session and goal existence, then returns a clear
 *              not-ready response until Goal Architect ships in Milestone 4.
 *
 * @responsibilities
 * - Enforce `requireAdminSession()`.
 * - Verify the target goal exists (404 otherwise).
 * - Return HTTP 501 with `ready: false` without inventing projects or tasks.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-service.ts: getLifeOsGoalById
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

    return jsonNoStore(
      {
        ready: false,
        code: "GOAL_ARCHITECT_NOT_READY",
        milestone: 4,
        goalTitle: goal.title,
        message:
          "JARVIS Goal Architect arrives in Milestone 4. Automatic project and task decomposition is not enabled yet.",
      },
      501,
    );
  } catch (err) {
    return handleLifeOsError(
      err,
      "POST /api/admin/life-os/goals/[id]/decompose",
    );
  }
}
