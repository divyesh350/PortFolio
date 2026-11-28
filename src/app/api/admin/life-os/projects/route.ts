/**
 * @file route.ts
 * @description Collection handler for Workspace Projects (`/api/admin/life-os/projects`).
 *
 * @responsibilities
 * - GET: List WorkspaceProjects hydrated with `progressPct`, task counts, area, and goal.
 * - POST: Create a new WorkspaceProject.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-service.ts
 *
 * @usedBy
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
import {
  createLifeOsProject,
  listHydratedWorkspaceProjects,
} from "@/server/jarvis/life-os/life-os-service";

export async function GET(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const status = req.nextUrl.searchParams.get("status") ?? undefined;
    const areaId = req.nextUrl.searchParams.get("areaId") ?? undefined;
    const goalId = req.nextUrl.searchParams.get("goalId") ?? undefined;
    const projects = await listHydratedWorkspaceProjects({
      status,
      areaId,
      goalId,
    });
    return jsonNoStore({ projects });
  } catch (err) {
    return handleLifeOsError(err, "GET /api/admin/life-os/projects");
  }
}

export async function POST(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const body = await req.json().catch(() => null);
    const project = await createLifeOsProject(body);
    return jsonNoStore({ project }, 201);
  } catch (err) {
    return handleLifeOsError(err, "POST /api/admin/life-os/projects");
  }
}
