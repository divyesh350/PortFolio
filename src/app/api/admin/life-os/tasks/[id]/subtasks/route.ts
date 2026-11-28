/**
 * @file route.ts
 * @description Subtask creation handler (`/api/admin/life-os/tasks/[id]/subtasks`).
 *
 * @responsibilities
 * - POST: Create a new TaskSubtask attached to the parent JarvisTask.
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
import { createTaskSubtaskForTask } from "@/server/jarvis/life-os/life-os-service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const body = (await req.json().catch(() => null)) as {
      title?: string;
      isCompleted?: boolean;
      sortOrder?: number;
    } | null;

    if (!body || typeof body !== "object") {
      return jsonNoStore({ error: "Invalid subtask payload." }, 400);
    }

    const subtask = await createTaskSubtaskForTask(id, {
      title: String(body.title ?? ""),
      isCompleted: body.isCompleted,
      sortOrder: body.sortOrder,
    });
    return jsonNoStore({ subtask }, 201);
  } catch (err) {
    return handleLifeOsError(
      err,
      "POST /api/admin/life-os/tasks/[id]/subtasks",
    );
  }
}
