/**
 * @file page.tsx
 * @description Server Component route for /admin/saas-metrics (Founder SaaS Funnel & MRR).
 */

import { requireAdminSession } from "@/server/auth/session";
import { PageHeader } from "@/components/admin/page-header";
import { SaasMetricsDashboard } from "@/components/admin/analytics/SaasMetricsDashboard";

export default async function SaasMetricsPage() {
  await requireAdminSession();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="FOUNDER ANALYTICS"
        title="SaaS Metrics"
        description="Monitor multi-tenant MRR, plan tier distribution, metered browser usage, and 5-stage onboarding conversion."
      />
      <SaasMetricsDashboard />
    </div>
  );
}
