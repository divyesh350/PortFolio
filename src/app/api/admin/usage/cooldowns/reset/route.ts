/**
 * @file route.ts
 * @description Admin endpoint to manually clear an active 429 cooldown or
 *              deployment-scoped `schema_invalid` circuit breaker from `/admin/usage`.
 *
 * @responsibilities
 * - Enforce admin JWT session via `requireAdminSession`.
 * - Validate `{ provider, model, kind }` with Zod.
 * - Call `resetModelCircuitBreakers` and return the cleared counts.
 *
 * @dependencies
 * - next/server: NextRequest, NextResponse
 * - zod: payload validation
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/usage-repository: resetModelCircuitBreakers
 *
 * @usedBy
 * - src/components/admin/usage/UsageObservabilityDashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { type NextRequest, NextResponse } from "next/server";
import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import { resetModelCircuitBreakers } from "@/server/jarvis/usage-repository";

const resetSchema = z.object({
  provider: z.string().trim().min(1).max(40),
  model: z.string().trim().min(1).max(120),
  kind: z.enum(["cooldown", "schema", "all"]).default("all"),
});

export async function POST(request: NextRequest): Promise<NextResponse> {
  const session = await requireAdminSession().catch(() => null);
  if (!session) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const body = await request.json().catch(() => null);
  const parsed = resetSchema.safeParse(body);
  if (!parsed.success) {
    return NextResponse.json(
      { error: parsed.error.issues[0]?.message ?? "Invalid payload." },
      { status: 400 },
    );
  }

  try {
    const result = await resetModelCircuitBreakers(parsed.data);
    return NextResponse.json({ ok: true, ...result }, { status: 200 });
  } catch (err) {
    return NextResponse.json(
      {
        error:
          err instanceof Error
            ? err.message
            : "Failed to reset model circuit breaker.",
      },
      { status: 500 },
    );
  }
}
