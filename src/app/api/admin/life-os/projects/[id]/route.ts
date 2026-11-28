/**
 * @file route.ts
 * @description Item handler for Workspace Projects (`/api/admin/life-os/projects/[id]`).
 *
 * @responsibilities
 * - PATCH: Update an existing WorkspaceProject and return recomputed progressPct.
 * - DELETE: Delete a WorkspaceProject cleanly.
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
  deleteLifeOsProject,
  updateLifeOsProject,
} from "@/server/jarvis/life-os/life-os-service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const body = await req.json().catch(() => null);
    const project = await updateLifeOsProject(id, body);
    return jsonNoStore({ project });
  } catch (err) {
    return handleLifeOsError(err, "PATCH /api/admin/life-os/projects/[id]");
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    await deleteLifeOsProject(id);
    return jsonNoStore({ success: true });
  } catch (err) {
    return handleLifeOsError(err, "DELETE /api/admin/life-os/projects/[id]");
  }
}
