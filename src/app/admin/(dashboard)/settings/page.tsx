/**
 * @file page.tsx
 * @description Server Component route for /admin/settings.
 *              Displays encrypted AI provider key configuration with zero-exposure status.
 *
 * @responsibilities
 * - Authenticate via requireAdminSession().
 * - Fetch initial provider key status (source, lastFour) on server.
 * - Render PageHeader and SettingsDashboard client container.
 *
 * @dependencies
 * - src/server/auth/session.ts: Admin session guard
 * - src/server/jarvis/provider-secret-service.ts: Key status loader
 * - src/components/admin/page-header.tsx: Standard page header
 * - src/components/admin/settings/settings-dashboard.tsx: Client dashboard
 *
 * @usedBy
 * - Next.js App Router (/admin/settings)
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { requireAdminSession } from "@/server/auth/session";
import { getProviderKeyStatus } from "@/server/jarvis/provider-secret-service";
import { PageHeader } from "@/components/admin/page-header";
import { SettingsDashboard } from "@/components/admin/settings/settings-dashboard";

export const metadata = {
  title: "AI Provider Keys & Secrets | Admin Dashboard",
};

export default async function AdminSettingsPage() {
  await requireAdminSession();
  const providers = await getProviderKeyStatus();

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SECURITY & INTEGRATIONS"
        title="AI Provider Keys"
        description="Configure AES-256-GCM encrypted API keys for Groq, Gemini, and OpenRouter. Database secrets take precedence over environment variables."
      />
      <SettingsDashboard initialProviders={providers} />
    </div>
  );
}
