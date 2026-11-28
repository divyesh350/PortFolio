/**
 * @file route.ts
 * @description Collection handler for Money OS Recurring Commitments
 *              (`/api/admin/life-os/finance/commitments`).
 *
 * @responsibilities
 * - GET: Return `RecurringCommitment` rows hydrated with `paidThisMonth` in Asia/Kolkata.
 * - POST: Create a `RecurringCommitment` (`amountPaise` or `amountRupees`) and return
 *         refreshed Money OS snapshot.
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
  getHydratedRecurringCommitments,
  getMoneyOsSnapshot,
} from "@/server/jarvis/life-os/finance-os-service";
import { createRecurringCommitment } from "@/server/jarvis/life-os/life-os-repository";

export async function GET() {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const data = await getHydratedRecurringCommitments();
    return jsonNoStore(data);
  } catch (err) {
    return handleLifeOsError(err, "GET /api/admin/life-os/finance/commitments");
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

    const amountPaise =
      typeof body?.amountPaise === "number"
        ? body.amountPaise
        : typeof body?.amountRupees === "number"
          ? Math.round(body.amountRupees * 100)
          : NaN;

    const category =
      typeof body?.category === "string"
        ? normalizeFinanceCategory(body.category)
        : "";

    const commitment = await createRecurringCommitment({
      title: typeof body?.title === "string" ? body.title : "",
      category,
      amountPaise,
      dayOfMonth: Number(body?.dayOfMonth),
      isActive: typeof body?.isActive === "boolean" ? body.isActive : true,
      note: typeof body?.note === "string" ? body.note : null,
    });
    const snapshot = await getMoneyOsSnapshot();
    return jsonNoStore({ commitment, snapshot }, 201);
  } catch (err) {
    return handleLifeOsError(
      err,
      "POST /api/admin/life-os/finance/commitments",
    );
  }
}
