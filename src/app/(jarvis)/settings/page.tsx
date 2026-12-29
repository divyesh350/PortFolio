"use client";
import { PageHeader } from "@/components/jarvis/spatial/workspace-page-header";
import {
  JarvisPageShell,
  JarvisStatusBanner,
} from "@/components/jarvis/jarvis-hud-nav";
import { Button } from "@/components/ui/button";
import { Save } from "lucide-react";

import AppearancePanel from "@/components/jarvis/settings/appearance-panel";
import ChannelsPanel from "@/components/jarvis/settings/channels-panel";
import ConnectorsPanel from "@/components/jarvis/settings/connectors-panel";
import DataDeletePanel from "@/components/jarvis/settings/data-delete-panel";
import DecisionIntelligencePanel from "@/components/jarvis/settings/decision-intelligence-panel";
import ModelsPanel from "@/components/jarvis/settings/models-panel";
import PreferencesPanel from "@/components/jarvis/settings/preferences-panel";
import SecretsPanel from "@/components/jarvis/settings/secrets-panel";
import { useSettingsWorkspace } from "@/components/jarvis/settings/use-settings-workspace";
import VoicePanel from "@/components/jarvis/settings/voice-panel";
import WorkspacePanel from "@/components/jarvis/settings/workspace-panel";
export default function SettingsPage() {
  const workspace = useSettingsWorkspace();
  const { notice, setNotice, handleSubmit, connectors, saving } = workspace;
  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Control Console"
        title="Settings, API Keys Vault & Agents"
        description="Store encrypted platform API keys, configure multi-agent model routing, connect Gmail monitoring, and tune voice behavior."
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <AppearancePanel />

      {/* Encrypted API Keys Vault */}
      <SecretsPanel {...workspace} />

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Multi-Agent Model Matrix & Browser Default */}
        <ModelsPanel {...workspace} />

        <DecisionIntelligencePanel {...workspace} />

        {/* Google Workspace & Gmail Monitor */}
        <WorkspacePanel {...workspace} />

        <ChannelsPanel {...workspace} />

        {/* Live Connectors Health */}
        {connectors.length > 0 ? <ConnectorsPanel {...workspace} /> : null}

        {/* Assistant & Voice */}
        <VoicePanel {...workspace} />

        {/* Proactive Assistant, Timezone & Quiet Hours */}
        <PreferencesPanel {...workspace} />

        <div className="flex justify-end">
          <Button type="submit" variant="primary" size="lg" disabled={saving}>
            <Save className="size-4" aria-hidden="true" />
            <span>{saving ? "Saving…" : "Save Settings"}</span>
          </Button>
        </div>
      </form>

      <DataDeletePanel />
    </JarvisPageShell>
  );
}
