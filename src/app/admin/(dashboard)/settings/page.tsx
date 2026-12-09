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
import {
  INNGEST_SECRET_KINDS,
  getInngestSettingsStatus,
  type InngestSecretKind,
} from "@/server/jarvis/jobs/inngest-secret-service";
import { getGoogleWorkspaceStatus } from "@/server/jarvis/google/google-auth";
import { PageHeader } from "@/components/admin/page-header";
import { BillingPanel } from "@/components/admin/settings/BillingPanel";
import type {
  SerializedB2FieldStatus,
  SerializedB2SettingsStatus,
} from "@/components/admin/settings/b2-storage-card";
import type {
  SerializedInngestFieldStatus,
  SerializedInngestSettingsStatus,
} from "@/components/admin/settings/inngest-keys-card";
import { SettingsDashboard } from "@/components/admin/settings/settings-dashboard";

export const metadata = {
  title: "Keys & Telegram Secrets | Admin Dashboard",
};

export default async function AdminSettingsPage() {
  await requireAdminSession();
  const [
    providers,
    telegram,
    upstash,
    integrations,
    b2Status,
    inngestStatus,
    googleStatus,
  ] = await Promise.all([
    getProviderKeyStatus(),
    getTelegramSettingsStatus(),
    getUpstashSettingsStatus(),
    getIntegrationSettingsStatus(),
    getB2SettingsStatus(),
    getInngestSettingsStatus(),
    getGoogleWorkspaceStatus(),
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

  // --- Inngest serialization (Date → ISO string for client boundary) ---
  const inngestFields = {} as Record<
    InngestSecretKind,
    SerializedInngestFieldStatus
  >;
  for (const kind of INNGEST_SECRET_KINDS) {
    const f = inngestStatus.fields[kind];
    inngestFields[kind] = {
      ...f,
      updatedAt: f.updatedAt ? new Date(f.updatedAt).toISOString() : null,
    };
  }
  const initialInngest: SerializedInngestSettingsStatus = {
    configured: inngestStatus.configured,
    canSend: inngestStatus.canSend,
    canVerifyCallbacks: inngestStatus.canVerifyCallbacks,
    isDevMode: inngestStatus.isDevMode,
    fields: inngestFields,
  };

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Keys"
        description="Configure AES-256-GCM encrypted API keys, Browserless, Google Places, Backblaze B2, Murf, Firecrawl, Upstash, and Telegram. Secrets stay masked. Voice and model choices live on Settings."
      />
      <SettingsDashboard
        initialProviders={providers}
        initialTelegram={telegram}
        initialUpstash={upstash}
        initialIntegrations={integrations}
        initialB2Status={initialB2Status}
        initialInngest={initialInngest}
        initialGoogleStatus={{
          ...googleStatus,
          scopes: [...googleStatus.scopes],
        }}
      />
      <BillingPanel />
    </div>
  );
}
