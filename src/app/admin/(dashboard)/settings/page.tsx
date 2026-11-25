/**
 * @file page.tsx
 * @description Server Component route for /admin/settings.
 *              Displays encrypted AI provider key configuration and Telegram bot settings
 *              with zero-exposure status for masked secrets.
 *
 * @responsibilities
 * - Authenticate via requireAdminSession().
 * - Fetch initial AI provider and Telegram secret statuses on server.
 * - Render PageHeader and SettingsDashboard client container.
 *
 * @dependencies
 * - src/server/auth/session.ts: Admin session guard
 * - src/server/jarvis/provider-secret-service.ts: Key status loaders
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
import {
  getIntegrationSettingsStatus,
  getProviderKeyStatus,
  getTelegramSettingsStatus,
  getUpstashSettingsStatus,
} from "@/server/jarvis/provider-secret-service";
import { listAvailableVoices } from "@/server/jarvis/voice-service";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";
import { PageHeader } from "@/components/admin/page-header";
import { SettingsDashboard } from "@/components/admin/settings/settings-dashboard";

export const metadata = {
  title: "Keys & Telegram Secrets | Admin Dashboard",
};

export default async function AdminSettingsPage() {
  await requireAdminSession();
  const [providers, telegram, upstash, integrations, voiceSettings, voices] =
    await Promise.all([
      getProviderKeyStatus(),
      getTelegramSettingsStatus(),
      getUpstashSettingsStatus(),
      getIntegrationSettingsStatus(),
      getJarvisSettings(),
      listAvailableVoices().catch(() => []),
    ]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Keys"
        description="Configure AES-256-GCM encrypted API keys, voice synthesis, Firecrawl search, Upstash Redis/QStash, and Telegram bot settings. Database secrets override environment variables."
      />
      <SettingsDashboard
        initialProviders={providers}
        initialTelegram={telegram}
        initialUpstash={upstash}
        initialIntegrations={integrations}
        initialVoiceSettings={voiceSettings}
        initialVoices={voices}
      />
    </div>
  );
}
