/**
 * @file route.ts
 * @description Payment handler for Money OS Recurring Commitments
 *              (`/api/admin/life-os/finance/commitments/[id]/pay`).
 *
 * @responsibilities
 * - POST: Refuse duplicate IST-month payments matching title, category, and amount (409),
 *         otherwise write one ledger entry via `logExpenseFromUiAction` or
 *         `logLoanPaymentFromUiAction` without embedding the commitment ID.
 *
 * @dependencies
 * - next/server: NextRequest
 * - src/server/actions/jarvis-phase2.actions.ts
 * - src/server/jarvis/life-os/api-helpers.ts
 * - src/server/jarvis/life-os/finance-os-helpers.ts
 * - src/server/jarvis/life-os/finance-os-service.ts
 * - src/server/jarvis/money.ts
 *
 * @usedBy
 * - Money OS API clients
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import type { NextRequest } from "next/server";
import {
  logExpenseFromUiAction,
  logLoanPaymentFromUiAction,
} from "@/server/actions/jarvis-phase2.actions";
import {
  handleLifeOsError,
  jsonNoStore,
  requireLifeOsAdmin,
} from "@/server/jarvis/life-os/api-helpers";
import {
  isLoanCategory,
  normalizeFinanceCategory,
} from "@/server/jarvis/life-os/finance-os-helpers";
import {
  assertCommitmentNotPaidThisMonth,
  getMoneyOsSnapshot,
} from "@/server/jarvis/life-os/finance-os-service";
import { paiseToRupees } from "@/server/jarvis/money";

interface RouteContext {
  params: Promise<{ id: string }>;
}

export async function POST(_req: NextRequest, context: RouteContext) {
  const unauthorized = await requireLifeOsAdmin();
  if (unauthorized) return unauthorized;

  try {
    const { id } = await context.params;
    const commitment = await assertCommitmentNotPaidThisMonth(id);
    const amountRupees = paiseToRupees(commitment.amountPaise);

    const logRes = isLoanCategory(commitment.category)
      ? await logLoanPaymentFromUiAction(amountRupees, commitment.title)
      : await logExpenseFromUiAction(
          amountRupees,
          normalizeFinanceCategory(commitment.category),
          commitment.title,
        );

    if (!logRes.success) {
      return jsonNoStore(
        { error: logRes.error || "Failed to log commitment payment." },
        400,
      );
    }

    const snapshot = await getMoneyOsSnapshot();
    return jsonNoStore({ success: true, snapshot });
  } catch (err) {
    return handleLifeOsError(
      err,
      "POST /api/admin/life-os/finance/commitments/[id]/pay",
    );
  }
}
