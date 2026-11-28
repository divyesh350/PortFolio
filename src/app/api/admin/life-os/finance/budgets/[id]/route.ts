/**
 * @file route.ts
 * @description Item handler for Money OS Category Budgets
 *              (`/api/admin/life-os/finance/budgets/[id]`).
 *
 * @responsibilities
 * - DELETE: Delete a `FinanceBudget` row by ID and return refreshed Money OS snapshot.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/db/prisma.ts: getPrisma
 * - src/server/jarvis/life-os/api-helpers.ts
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
import { getMoneyOsSnapshot } from "@/server/jarvis/life-os/finance-os-service";
import { deleteFinanceBudget } from "@/server/jarvis/life-os/life-os-repository";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function DELETE(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const existing = await getPrisma().financeBudget.findUnique({
      where: { id },
    });
    if (!existing) {
      return jsonNoStore({ error: "Budget not found." }, 404);
    }

    await deleteFinanceBudget({ id });
    const snapshot = await getMoneyOsSnapshot();
    return jsonNoStore({ success: true, snapshot });
  } catch (err) {
    return handleLifeOsError(
      err,
      "DELETE /api/admin/life-os/finance/budgets/[id]",
    );
  }
}
