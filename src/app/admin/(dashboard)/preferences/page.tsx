import { requireAdminSession } from "@/server/auth/session";
import { getProviderKeyStatus } from "@/server/jarvis/provider-secret-service";
import { listAvailableVoices } from "@/server/jarvis/voice-service";
import { getJarvisSettings } from "@/server/jarvis/voice-settings-repository";
import {
  computeMurfQuotaSnapshot,
  getMurfMonthlyUsageChars,
} from "@/server/jarvis/voice/tts-router";
import { PageHeader } from "@/components/admin/page-header";
import { PreferencesDashboard } from "@/components/admin/settings/preferences-dashboard";

export const metadata = {
  title: "Settings | Admin Dashboard",
};

export default async function AdminPreferencesPage() {
  await requireAdminSession();
  const [providers, voiceSettings, voices, usedMurfChars] = await Promise.all([
    getProviderKeyStatus(),
    getJarvisSettings(),
    listAvailableVoices().catch(() => []),
    getMurfMonthlyUsageChars().catch(() => 0),
  ]);
  const quota = computeMurfQuotaSnapshot(
    usedMurfChars,
    voiceSettings.murfMonthlyCharCap,
  );

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="SYSTEMS"
        title="Settings"
        description="Voice synthesis for live call and Telegram, LangGraph orchestration controls, and manual model overrides. Secrets stay on Keys."
      />
      <PreferencesDashboard
        initialProviders={providers}
        initialVoiceSettings={voiceSettings}
        initialVoices={voices}
        initialMurfMonthlyUsage={{
          usedChars: quota.usedChars,
          monthlyCap: quota.monthlyCap,
          percentUsed: quota.percentUsed,
          warningLevel: quota.warningLevel,
        }}
      />
    </div>
  );
}
