/**
 * @file route.ts
 * @description Subtask item handler (`/api/admin/life-os/tasks/[id]/subtasks/[subtaskId]`).
 *
 * @responsibilities
 * - PATCH: Toggle completion or update title/sortOrder of a TaskSubtask owned by task `[id]`.
 * - DELETE: Delete a TaskSubtask owned by task `[id]`.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-service.ts
 *
 * @usedBy
 * - src/components/admin/life-os/task-detail-drawer.tsx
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
  deleteTaskSubtaskForTask,
  updateTaskSubtaskForTask,
} from "@/server/jarvis/life-os/life-os-service";

interface RouteContext {
  params: Promise<{ id: string; subtaskId: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id, subtaskId } = await context.params;
    const body = (await req.json().catch(() => ({}))) as {
      title?: string;
      isCompleted?: boolean;
      sortOrder?: number;
      toggle?: boolean;
    } | null;

    const subtask = await updateTaskSubtaskForTask(id, subtaskId, {
      title: body?.title,
      isCompleted: body?.isCompleted,
      sortOrder: body?.sortOrder,
      toggle:
        body?.toggle ??
        (body?.isCompleted === undefined && body?.title === undefined
          ? true
          : false),
    });
    return jsonNoStore({ subtask });
  } catch (err) {
    return handleLifeOsError(
      err,
      "PATCH /api/admin/life-os/tasks/[id]/subtasks/[subtaskId]",
    );
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id, subtaskId } = await context.params;
    await deleteTaskSubtaskForTask(id, subtaskId);
    return jsonNoStore({ success: true });
  } catch (err) {
    return handleLifeOsError(
      err,
      "DELETE /api/admin/life-os/tasks/[id]/subtasks/[subtaskId]",
    );
  }
}
