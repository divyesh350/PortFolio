/**
 * @file route.ts
 * @description Collection handler for Life OS Tasks (`/api/admin/life-os/tasks`).
 *
 * @responsibilities
 * - GET: List JarvisTask rows hydrated with normalized status (`pending` -> `todo`),
 *        subtasks, linked WorkspaceProject, and linked LifeGoal.
 * - POST: Create a JarvisTask accepting `backlog | todo | in_progress | completed`
 *         and `pending` as an alias of `todo`.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-service.ts
 *
 * @usedBy
 * - src/components/admin/life-os/workspace-dashboard.tsx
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
import {
  createWorkspaceTask,
  listWorkspaceTasks,
} from "@/server/jarvis/life-os/life-os-service";

export async function GET(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const status = req.nextUrl.searchParams.get("status") ?? undefined;
    const priority = req.nextUrl.searchParams.get("priority") ?? undefined;
    const workspaceProjectId =
      req.nextUrl.searchParams.get("workspaceProjectId") ?? undefined;
    const goalId = req.nextUrl.searchParams.get("goalId") ?? undefined;

    const tasks = await listWorkspaceTasks({
      status,
      priority,
      workspaceProjectId,
      goalId,
    });
    return jsonNoStore({ tasks });
  } catch (err) {
    return handleLifeOsError(err, "GET /api/admin/life-os/tasks");
  }
}

export async function POST(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const body = await req.json().catch(() => null);
    const task = await createWorkspaceTask(body);
    return jsonNoStore({ task }, 201);
  } catch (err) {
    return handleLifeOsError(err, "POST /api/admin/life-os/tasks");
  }
}
