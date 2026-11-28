/**
 * @file route.ts
 * @description Item handler for Life OS Tasks (`/api/admin/life-os/tasks/[id]`).
 *
 * @responsibilities
 * - PATCH: Update task fields or status (`backlog | todo | in_progress | completed | pending`)
 *          without rewriting existing `pending` rows on non-status edits.
 * - DELETE: Delete a JarvisTask and cascade its TaskSubtasks.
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
  deleteWorkspaceTask,
  updateWorkspaceTask,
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
    const task = await updateWorkspaceTask(id, body);
    return jsonNoStore({ task });
  } catch (err) {
    return handleLifeOsError(err, "PATCH /api/admin/life-os/tasks/[id]");
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    await deleteWorkspaceTask(id);
    return jsonNoStore({ success: true });
  } catch (err) {
    return handleLifeOsError(err, "DELETE /api/admin/life-os/tasks/[id]");
  }
}
