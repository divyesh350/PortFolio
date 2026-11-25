import { requireAdminSession } from "@/server/auth/session";
import { getProviderKeyStatus } from "@/server/jarvis/provider-secret-service";
import { listAvailableVoices } from "@/server/jarvis/voice-service";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";
import { PageHeader } from "@/components/admin/page-header";
import { PreferencesDashboard } from "@/components/admin/settings/preferences-dashboard";

export const metadata = {
  title: "Settings | Admin Dashboard",
};

export default async function AdminPreferencesPage() {
  await requireAdminSession();
  const [providers, voiceSettings, voices] = await Promise.all([
    getProviderKeyStatus(),
    getJarvisSettings(),
    listAvailableVoices().catch(() => []),
  ]);

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Settings"
        description="Voice synthesis for live call and Telegram, plus fast and reasoning model picks for each connected AI provider. Secrets stay on Keys."
      />
      <PreferencesDashboard
        initialProviders={providers}
        initialVoiceSettings={voiceSettings}
        initialVoices={voices}
      />
    </div>
  );
}
