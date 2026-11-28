/**
 * @file route.ts
 * @description Item handler for Life OS Areas (`/api/admin/life-os/areas/[id]`).
 *
 * @responsibilities
 * - PATCH: Update an existing LifeArea.
 * - DELETE: Delete a LifeArea (linked goals/projects remain intact with areaId=null).
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-repository.ts
 *
 * @usedBy
 * - src/components/admin/life-os/goals-dashboard.tsx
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
  deleteLifeArea,
  getLifeAreaById,
  updateLifeArea,
} from "@/server/jarvis/life-os/life-os-repository";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const existing = await getLifeAreaById(id);
    if (!existing) {
      return jsonNoStore({ error: "Life area not found." }, 404);
    }

    const body = await req.json().catch(() => null);
    const area = await updateLifeArea(id, body);
    return jsonNoStore({ area });
  } catch (err) {
    return handleLifeOsError(err, "PATCH /api/admin/life-os/areas/[id]");
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const existing = await getLifeAreaById(id);
    if (!existing) {
      return jsonNoStore({ error: "Life area not found." }, 404);
    }

    await deleteLifeArea(id);
    return jsonNoStore({ success: true });
  } catch (err) {
    return handleLifeOsError(err, "DELETE /api/admin/life-os/areas/[id]");
  }
}
