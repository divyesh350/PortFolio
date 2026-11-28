/**
 * @file route.ts
 * @description Collection handler for Life OS Areas (`/api/admin/life-os/areas`).
 *
 * @responsibilities
 * - GET: List active (or all) LifeArea records ordered by sortOrder.
 * - POST: Validate and create a new LifeArea while rejecting duplicate slugs.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/life-os-repository.ts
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
import {
  createLifeArea,
  createLifeAreaSchema,
  getLifeAreaBySlug,
  listLifeAreas,
  slugifyLifeAreaName,
} from "@/server/jarvis/life-os/life-os-repository";

export async function GET(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const includeArchived =
      req.nextUrl.searchParams.get("includeArchived") === "true";
    const areas = await listLifeAreas({ includeArchived });
    return jsonNoStore({ areas });
  } catch (err) {
    return handleLifeOsError(err, "GET /api/admin/life-os/areas");
  }
}

export async function POST(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const body = await req.json().catch(() => null);
    const parsed = createLifeAreaSchema.parse(body);
    const candidateSlug = parsed.slug || slugifyLifeAreaName(parsed.name);

    if (candidateSlug) {
      const existing = await getLifeAreaBySlug(candidateSlug);
      if (existing) {
        return jsonNoStore(
          { error: `An area named "${existing.name}" already exists.` },
          409,
        );
      }
    }

    const area = await createLifeArea(parsed);
    return jsonNoStore({ area }, 201);
  } catch (err) {
    return handleLifeOsError(err, "POST /api/admin/life-os/areas");
  }
}
