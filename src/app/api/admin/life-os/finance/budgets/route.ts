/**
 * @file route.ts
 * @description Collection handler for Money OS Category Budgets
 *              (`/api/admin/life-os/finance/budgets`).
 *
 * @responsibilities
 * - GET: Return active `FinanceBudget` rows hydrated with current IST month spending
 *        and 80% / 100% alert thresholds.
 * - POST: Upsert a category budget (`monthlyLimitPaise` or `monthlyLimitRupees`)
 *         and return refreshed Money OS snapshot.
 *
 * @dependencies
 * - next/server: NextRequest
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
import {
  handleLifeOsError,
  jsonNoStore,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";
import { normalizeFinanceCategory } from "@/server/jarvis/life-os/finance-os-helpers";
import {
  getHydratedFinanceBudgets,
  getMoneyOsSnapshot,
} from "@/server/jarvis/life-os/finance-os-service";
import { upsertFinanceBudget } from "@/server/jarvis/life-os/life-os-repository";

export async function GET() {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const data = await getHydratedFinanceBudgets();
    return jsonNoStore(data);
  } catch (err) {
    return handleLifeOsError(err, "GET /api/admin/life-os/finance/budgets");
  }
}

export async function POST(req: NextRequest) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const body = (await req.json().catch(() => null)) as Record<
      string,
      unknown
    > | null;

    const category =
      typeof body?.category === "string"
        ? normalizeFinanceCategory(body.category)
        : "";
    const monthlyLimitPaise =
      typeof body?.monthlyLimitPaise === "number"
        ? body.monthlyLimitPaise
        : typeof body?.monthlyLimitRupees === "number"
          ? Math.round(body.monthlyLimitRupees * 100)
          : NaN;

    const budget = await upsertFinanceBudget({
      category,
      monthlyLimitPaise,
      isActive: typeof body?.isActive === "boolean" ? body.isActive : true,
    });
    const snapshot = await getMoneyOsSnapshot();
    return jsonNoStore({ budget, snapshot });
  } catch (err) {
    return handleLifeOsError(err, "POST /api/admin/life-os/finance/budgets");
  }
}
