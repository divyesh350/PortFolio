/**
 * @file page.tsx
 * @description Server Component route for `/admin/finance` (Money OS).
 *              Authenticates admin session, loads Money OS cashflow summary, category
 *              budgets, `goalType: "financial"` goals, recurring commitments, and ledger
 *              entries on the server, and renders `MoneyOsDashboard`.
 *
 * @responsibilities
 * - Enforce admin authentication via `requireAdminSession()`.
 * - Load `getMoneyOsSnapshot()` on the server.
 * - Render `MoneyOsDashboard` client workspace (career pipeline lives on `/admin/career`).
 *
 * @dependencies
 * - src/server/auth/session.ts: requireAdminSession
 * - src/server/jarvis/life-os/finance-os-service.ts: getMoneyOsSnapshot
 * - src/components/admin/jarvis/money-os-dashboard.tsx: MoneyOsDashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/finance)
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { MoneyOsDashboard } from "@/components/admin/jarvis/money-os-dashboard";
import { requireAdminSession } from "@/server/auth/session";
import {
  getMoneyOsSnapshot,
  type MoneyOsSnapshot,
} from "@/server/jarvis/life-os/finance-os-service";

export const metadata = {
  title: "Finance | JARVIS Life OS",
};

export default async function AdminFinancePage() {
  await requireAdminSession();

  let snapshot: MoneyOsSnapshot | null = null;
  let loadError: string | null = null;

  try {
    snapshot = await getMoneyOsSnapshot();
  } catch (err) {
    loadError = err instanceof Error ? err.message : "Failed to load Money OS.";
  }

  if (loadError || !snapshot) {
    return (
      <div className="rounded-lg border border-red/40 bg-red/10 p-6 text-red">
        <h2 className="mb-2 font-display text-xl font-bold uppercase">
          Failed to load Money OS
        </h2>
        <p className="text-sm">{loadError ?? "Finance data unavailable."}</p>
      </div>
    );
  }

  return <MoneyOsDashboard initialData={snapshot} />;
}
