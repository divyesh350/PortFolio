/**
 * @file finance-os.actions.ts
 * @description Admin-only Next.js Server Actions for Money OS (`/admin/finance`).
 *              Reuses `logExpenseFromUiAction` and `logLoanPaymentFromUiAction` for expense
 *              and loan logging, adds direct income logging, canonical baseline goal updates,
 *              duplicate-guarded recurring commitment payments, and transactional soft-voiding
 *              via `voidFinanceEntryInTx`.
 *
 * @responsibilities
 * - Enforce `requireAdminSession()` on every action.
 * - Return updated `MoneyOsSnapshot` after mutations.
 * - Route recurring commitment "Log as Paid" through `logExpenseFromUiAction` or
 *   `logLoanPaymentFromUiAction` while refusing duplicate IST-month payments.
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/actions/jarvis-phase2.actions.ts: logExpenseFromUiAction, logLoanPaymentFromUiAction
 * - src/server/jarvis/finance-repository.ts: logIncomeEntry
 * - src/server/jarvis/profile-repository.ts: upsertLifeGoal
 * - src/server/jarvis/money.ts: paiseToRupees
 * - src/server/jarvis/life-os/finance-os-helpers.ts: isLoanCategory, normalizeFinanceCategory
 * - src/server/jarvis/life-os/finance-os-service.ts
 *
 * @usedBy
 * - src/components/admin/jarvis/money-os-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use server";

import { z } from "zod";
import { requireAdminSession } from "@/server/auth/session";
import {
  logExpenseFromUiAction,
  logLoanPaymentFromUiAction,
} from "@/server/actions/jarvis-phase2.actions";
import { logIncomeEntry } from "@/server/jarvis/finance-repository";
import {
  isLoanCategory,
  normalizeFinanceCategory,
} from "@/server/jarvis/life-os/finance-os-helpers";
import {
  assertCommitmentNotPaidThisMonth,
  getMoneyOsSnapshot,
  voidFinanceEntryByAdmin,
  type MoneyOsSnapshot,
} from "@/server/jarvis/life-os/finance-os-service";
import { paiseToRupees } from "@/server/jarvis/money";
import { upsertLifeGoal } from "@/server/jarvis/profile-repository";

interface MoneyOsActionResult {
  success: boolean;
  data?: MoneyOsSnapshot;
  error?: string;
}

const incomeUiSchema = z.object({
  amountRupees: z.number().positive("Income amount must be greater than zero."),
  category: z.string().trim().min(1).max(60).default("salary"),
  description: z.string().trim().min(1, "Description is required.").max(200),
});

const baselineGoalUiSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.literal("income"),
    currentRupees: z
      .number()
      .finite()
      .nonnegative("Monthly income baseline must be zero or positive."),
    goalTargetRupees: z
      .number()
      .finite()
      .positive("Target income must be positive.")
      .nullable()
      .optional(),
  }),
  z.object({
    kind: z.literal("loan_principal"),
    principalRupees: z
      .number()
      .finite()
      .nonnegative("Loan principal must be zero or positive."),
    monthlyTargetRupees: z
      .number()
      .finite()
      .positive("Monthly payoff target must be positive.")
      .nullable()
      .optional(),
  }),
]);

export async function getMoneyOsDataAction(): Promise<MoneyOsActionResult> {
  await requireAdminSession();
  try {
    const data = await getMoneyOsSnapshot();
    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to load Money OS data.",
    };
  }
}

export async function logExpenseMoneyOsAction(
  amountRupees: number,
  category: string,
  description: string,
): Promise<MoneyOsActionResult> {
  await requireAdminSession();
  const res = await logExpenseFromUiAction(amountRupees, category, description);
  if (!res.success) {
    return {
      success: false,
      error: res.error || "Failed to record expense.",
    };
  }
  const data = await getMoneyOsSnapshot();
  return { success: true, data };
}

export async function logLoanPaymentMoneyOsAction(
  amountRupees: number,
  notes?: string,
): Promise<MoneyOsActionResult> {
  await requireAdminSession();
  const res = await logLoanPaymentFromUiAction(amountRupees, notes);
  if (!res.success) {
    return {
      success: false,
      error: res.error || "Failed to record loan payment.",
    };
  }
  const data = await getMoneyOsSnapshot();
  return { success: true, data };
}

export async function logIncomeFromUiAction(
  amountRupees: number,
  category: string,
  description: string,
): Promise<MoneyOsActionResult> {
  await requireAdminSession();
  try {
    const parsed = incomeUiSchema.parse({
      amountRupees,
      category,
      description,
    });
    await logIncomeEntry({
      amountRupees: parsed.amountRupees,
      category: parsed.category,
      description: parsed.description,
    });
    const data = await getMoneyOsSnapshot();
    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to record income entry.",
    };
  }
}

export async function saveCanonicalFinanceGoalAction(
  input: z.input<typeof baselineGoalUiSchema>,
): Promise<MoneyOsActionResult> {
  await requireAdminSession();
  try {
    const parsed = baselineGoalUiSchema.parse(input);
    if (parsed.kind === "income") {
      await upsertLifeGoal({
        kind: "income",
        title: "Monthly Income",
        current: parsed.currentRupees,
        target: parsed.goalTargetRupees ?? parsed.currentRupees,
        unit: "INR/month",
      });
    } else {
      await upsertLifeGoal({
        kind: "loan_principal",
        title: "Loan Principal",
        target: parsed.principalRupees,
        unit: "INR",
      });
      if (parsed.monthlyTargetRupees != null) {
        await upsertLifeGoal({
          kind: "monthly_loan_target",
          title: "Monthly Loan Target",
          target: parsed.monthlyTargetRupees,
          unit: "INR/month",
        });
      }
    }

    const data = await getMoneyOsSnapshot();
    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to save financial baseline goal.",
    };
  }
}

export async function payRecurringCommitmentAction(
  commitmentId: string,
): Promise<MoneyOsActionResult> {
  await requireAdminSession();
  try {
    const commitment = await assertCommitmentNotPaidThisMonth(commitmentId);
    const amountRupees = paiseToRupees(commitment.amountPaise);

    if (isLoanCategory(commitment.category)) {
      const res = await logLoanPaymentFromUiAction(
        amountRupees,
        commitment.title,
      );
      if (!res.success) {
        return {
          success: false,
          error: res.error || "Failed to log loan commitment payment.",
        };
      }
    } else {
      const res = await logExpenseFromUiAction(
        amountRupees,
        normalizeFinanceCategory(commitment.category),
        commitment.title,
      );
      if (!res.success) {
        return {
          success: false,
          error: res.error || "Failed to log commitment payment.",
        };
      }
    }

    const data = await getMoneyOsSnapshot();
    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error
          ? err.message
          : "Failed to log commitment as paid.",
    };
  }
}

export async function voidFinanceEntryFromUiAction(
  entryId: string,
  reason: string,
): Promise<MoneyOsActionResult> {
  await requireAdminSession();
  try {
    await voidFinanceEntryByAdmin(entryId, reason);
    const data = await getMoneyOsSnapshot();
    return { success: true, data };
  } catch (err) {
    return {
      success: false,
      error:
        err instanceof Error ? err.message : "Failed to void finance entry.",
    };
  }
}
