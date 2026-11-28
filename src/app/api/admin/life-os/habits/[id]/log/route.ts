/**
 * @file route.ts
 * @description Day-cell toggle handler for Life OS Habits (`/api/admin/life-os/habits/[id]/log`).
 *
 * @responsibilities
 * - POST: Toggle completion for today or a past Asia/Kolkata calendar date via `logHabitEntry`
 *         and refuse future dates cleanly.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/habits-service.ts
 *
 * @usedBy
 * - src/components/admin/life-os/habits-dashboard.tsx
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
import { toggleLifeOsHabitDay } from "@/server/jarvis/life-os/habits-service";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const body = await req.json().catch(() => null);
    const studio = await toggleLifeOsHabitDay(id, body);
    return jsonNoStore({ success: true, studio });
  } catch (err) {
    return handleLifeOsError(err, "POST /api/admin/life-os/habits/[id]/log");
  }
}
