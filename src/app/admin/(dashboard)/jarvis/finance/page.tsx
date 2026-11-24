/**
 * @file page.tsx
 * @description Server Component route for /admin/jarvis/finance.
 *              Loads debt payoff metrics (₹66,000 to ₹0), monthly budget splits,
 *              recent financial transactions, and the AI Engineer career pipeline funnel.
 *
 * @responsibilities
 * - Authenticate via requireAdminSession() through getFinanceAndPipelineDataAction().
 * - Fetch initial finance summary and job pipeline metrics on the server.
 * - Render FinanceDashboard client container.
 *
 * @dependencies
 * - src/server/actions/jarvis-phase2.actions.ts: getFinanceAndPipelineDataAction
 * - src/components/admin/jarvis/finance-dashboard.tsx: FinanceDashboard container
 *
 * @usedBy
 * - Next.js App Router (/admin/jarvis/finance)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getFinanceAndPipelineDataAction } from "@/server/actions/jarvis-phase2.actions";
import { FinanceDashboard } from "@/components/admin/jarvis/finance-dashboard";

export const metadata = {
  title: "JARVIS Finance & Career Pipeline | Admin Dashboard",
};

export default async function AdminJarvisFinancePage() {
  const result = await getFinanceAndPipelineDataAction();

  if (!result.success || !result.data) {
    return (
      <div className="rounded-lg border border-red/40 bg-red/10 p-6 text-red">
        <h2 className="font-display text-xl font-bold uppercase mb-2">
          Failed to load Finance & Pipeline
        </h2>
        <p className="text-sm">
          {result.error || "An error occurred while loading finance data."}
        </p>
      </div>
    );
  }

  return (
    <FinanceDashboard
      initialFinance={result.data.finance}
      initialFunnelData={result.data.funnelData}
    />
  );
}
