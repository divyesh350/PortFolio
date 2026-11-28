/**
 * @file route.ts
 * @description Item handler for Money OS Recurring Commitments
 *              (`/api/admin/life-os/finance/commitments/[id]`).
 *
 * @responsibilities
 * - PATCH: Update an existing `RecurringCommitment`.
 * - DELETE: Delete a `RecurringCommitment` cleanly.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/finance-os-helpers.ts
 * - src/server/jarvis/life-os/finance-os-service.ts
 * - src/server/jarvis/life-os/life-os-repository.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/money-os-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import type { NextRequest } from "next/server";
import { getPrisma } from "@/server/db/prisma";
import {
  handleLifeOsError,
  jsonNoStore,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";
import { normalizeFinanceCategory } from "@/server/jarvis/life-os/finance-os-helpers";
import { getMoneyOsSnapshot } from "@/server/jarvis/life-os/finance-os-service";
import {
  deleteRecurringCommitment,
  updateRecurringCommitment,
} from "@/server/jarvis/life-os/life-os-repository";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function PATCH(req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const existing = await getPrisma().recurringCommitment.findUnique({
      where: { id },
    });
    if (!existing) {
      return jsonNoStore({ error: "Recurring commitment not found." }, 404);
    }

    const body = (await req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const amountPaise =
      typeof body?.amountPaise === "number"
        ? body.amountPaise
        : typeof body?.amountRupees === "number"
          ? Math.round(body.amountRupees * 100)
          : undefined;

    const commitment = await updateRecurringCommitment(id, {
      ...(typeof body?.title === "string" ? { title: body.title } : {}),
      ...(typeof body?.category === "string"
        ? { category: normalizeFinanceCategory(body.category) }
        : {}),
      ...(amountPaise !== undefined ? { amountPaise } : {}),
      ...(body?.dayOfMonth !== undefined
        ? { dayOfMonth: Number(body.dayOfMonth) }
        : {}),
      ...(typeof body?.isActive === "boolean"
        ? { isActive: body.isActive }
        : {}),
      ...(body?.note !== undefined
        ? { note: typeof body.note === "string" ? body.note : null }
        : {}),
    });

    const snapshot = await getMoneyOsSnapshot();
    return jsonNoStore({ commitment, snapshot });
  } catch (err) {
    return handleLifeOsError(
      err,
      "PATCH /api/admin/life-os/finance/commitments/[id]",
    );
  }
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const existing = await getPrisma().recurringCommitment.findUnique({
      where: { id },
    });
    if (!existing) {
      return jsonNoStore({ error: "Recurring commitment not found." }, 404);
    }

    await deleteRecurringCommitment(id);
    const snapshot = await getMoneyOsSnapshot();
    return jsonNoStore({ success: true, snapshot });
  } catch (err) {
    return handleLifeOsError(
      err,
      "DELETE /api/admin/life-os/finance/commitments/[id]",
    );
  }
}
