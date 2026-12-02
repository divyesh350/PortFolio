/**
 * @file route.ts
 * @description Collection handler for Life OS Goals (`/api/admin/life-os/goals`).
 *
 * @responsibilities
 * - GET: Return nested goal hierarchy with progressPct, driftDays, childGoals,
 *        linked project chips, direct tasks, habits, and LifeArea pills.
 * - POST: Create a new LifeGoal with `kind: "custom"` and optional parent/area links.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-service.ts
 *
 * @usedBy
 * - src/components/admin/life-os/goals-dashboard.tsx
 * - src/components/admin/life-os/workspace-dashboard.tsx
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
import { findNearDuplicateEntity } from "@/server/jarvis/content-integrity";
import {
  createLifeOsGoal,
  listGoalsTree,
} from "@/server/jarvis/life-os/life-os-service";

export async function GET(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const horizon = req.nextUrl.searchParams.get("horizon");
    const areaId = req.nextUrl.searchParams.get("areaId");
    const data = await listGoalsTree({ horizon, areaId });
    return jsonNoStore(data);
  } catch (err) {
    return handleLifeOsError(err, "GET /api/admin/life-os/goals");
  }
}

export async function POST(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const body = (await req.json().catch(() => null)) as
      (Record<string, unknown> & { confirmDuplicate?: boolean }) | null;
    if (
      body &&
      typeof body.title === "string" &&
      body.title.trim() &&
      !body.confirmDuplicate
    ) {
      const tree = await listGoalsTree().catch(() => ({ flatGoals: [] }));
      const active = tree.flatGoals.filter((g) => g.status !== "archived");
      const dup = findNearDuplicateEntity(body.title, active);
      if (dup) {
        return jsonNoStore(
          {
            error: `A goal titled "${dup.match.title}" already exists.`,
            warning: "possible_duplicate",
            duplicate: {
              id: dup.match.id,
              title: dup.match.title,
              status: dup.match.status,
              score: dup.score,
            },
          },
          409,
        );
      }
    }
    const goal = await createLifeOsGoal(
      (body ?? {}) as Parameters<typeof createLifeOsGoal>[0],
    );
    return jsonNoStore({ goal }, 201);
  } catch (err) {
    return handleLifeOsError(err, "POST /api/admin/life-os/goals");
  }
}
