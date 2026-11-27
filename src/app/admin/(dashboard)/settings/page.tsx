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
import {
  B2_SECRET_KINDS,
  getB2SettingsStatus,
  type B2SecretKind,
} from "@/server/jarvis/storage/b2-secret-service";
import { PageHeader } from "@/components/admin/page-header";
import type {
  SerializedB2FieldStatus,
  SerializedB2SettingsStatus,
} from "@/components/admin/settings/b2-storage-card";
import { SettingsDashboard } from "@/components/admin/settings/settings-dashboard";

export const metadata = {
  title: "Keys & Telegram Secrets | Admin Dashboard",
};

export default async function AdminSettingsPage() {
  await requireAdminSession();
  const [providers, telegram, upstash, integrations, b2Status] =
    await Promise.all([
      getProviderKeyStatus(),
      getTelegramSettingsStatus(),
      getUpstashSettingsStatus(),
      getIntegrationSettingsStatus(),
      getB2SettingsStatus(),
    ]);

  const serializedFields = {} as Record<B2SecretKind, SerializedB2FieldStatus>;
  for (const kind of B2_SECRET_KINDS) {
    const f = b2Status.fields[kind];
    serializedFields[kind] = {
      ...f,
      updatedAt: f.updatedAt ? new Date(f.updatedAt).toISOString() : null,
    };
  }
  const initialB2Status: SerializedB2SettingsStatus = {
    configured: b2Status.configured,
    fields: serializedFields,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Keys"
        description="Configure AES-256-GCM encrypted API keys, Backblaze B2 object storage, Murf and Firecrawl integration secrets, Upstash Redis/QStash, and Telegram bot settings. Voice and model choices live on Settings. Database secrets override environment variables."
      />
      <SettingsDashboard
        initialProviders={providers}
        initialTelegram={telegram}
        initialUpstash={upstash}
        initialIntegrations={integrations}
        initialB2Status={initialB2Status}
      />
    </div>
  );
}
