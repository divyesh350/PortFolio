import PairChrome from "../browser/pair-chrome";
import { Badge } from "@/components/ui/badge";
import { Switch } from "@/components/ui/switch";
import { Mail } from "lucide-react";
import type { SettingsWorkspace } from "./use-settings-workspace";
export default function WorkspacePanel({
  gmailConnected,
  gmailEmail,
  gmailLastSyncAt,
  googleServices,
  formData,
  setFormData,
}: SettingsWorkspace) {
  return (
    <>
      <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <Mail className="size-3.5" aria-hidden="true" />
              Google Workspace &amp; Proactive Gmail Monitor
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              {gmailConnected
                ? `Connected: ${gmailEmail}${gmailLastSyncAt ? ` · Last synced ${new Date(gmailLastSyncAt).toLocaleString()}` : ""}`
                : "Connect Google Workspace to enable Gmail inbox triage, approval-gated drafts, Calendar, and Google Tasks."}
            </p>
            <div className="mt-2 flex flex-wrap gap-1.5">
              {[
                {
                  key: "gmailRead",
                  label: "Gmail Read",
                  active: Boolean(googleServices?.gmailRead),
                },
                {
                  key: "gmailCompose",
                  label: "Gmail Compose",
                  active: Boolean(googleServices?.gmailCompose),
                },
                {
                  key: "calendar",
                  label: "Google Calendar",
                  active: Boolean(googleServices?.calendar),
                },
                {
                  key: "tasks",
                  label: "Google Tasks",
                  active: Boolean(googleServices?.tasks),
                },
                {
                  key: "profile",
                  label: "Google SSO Profile",
                  active: Boolean(googleServices?.profile),
                },
              ].map((svc) => (
                <Badge key={svc.key} dot tone={svc.active ? "ok" : "default"}>
                  {svc.label}
                </Badge>
              ))}
            </div>
          </div>
          <a
            href="/api/auth/google/connect-workspace?next=/settings"
            className="inline-flex items-center gap-1.5 rounded-lg bg-cd-btn-bg px-3 py-2 font-mono text-3xs font-semibold text-cd-btn-ink uppercase no-underline hover:bg-cd-btn-bg-hover"
          >
            {gmailConnected
              ? "Reconnect Google Workspace"
              : "Connect Gmail & Workspace"}
          </a>
          <PairChrome revokeOnly />
          <a
            className="text-xs underline"
            href="/api/auth/google/connect-workspace?extended=true&amp;next=/settings"
          >
            Enable Calendar edits and selected Drive files
          </a>
          <a
            className="text-xs underline"
            href="/api/auth/google/connect-workspace?mail_actions=true&amp;next=/settings"
          >
            Enable approved Gmail archive, mark read and trash actions
          </a>
        </div>
        <div className="flex flex-wrap items-center gap-6 border-t border-cd-line pt-3">
          <label className="flex items-center gap-3 text-xs text-cd-text">
            <Switch
              checked={formData.gmailMonitorEnabled}
              onCheckedChange={(checked) =>
                setFormData({ ...formData, gmailMonitorEnabled: checked })
              }
            />
            <span>Enable background Gmail attention monitor</span>
          </label>
          <label className="flex items-center gap-3 text-xs text-cd-text">
            <Switch
              checked={formData.skillLearningEnabled}
              onCheckedChange={(checked) =>
                setFormData({ ...formData, skillLearningEnabled: checked })
              }
            />
            <span>Learn from verified skill runs</span>
          </label>
          <label className="flex items-center gap-3 text-xs text-cd-text">
            <Switch
              checked={formData.editableApprovalsEnabled}
              onCheckedChange={(checked) =>
                setFormData({ ...formData, editableApprovalsEnabled: checked })
              }
            />
            <span>Edit AI approvals before saving</span>
          </label>
          <div className="flex items-center gap-2">
            <label className="font-mono text-3xs text-cd-muted uppercase">
              Poll every (min)
            </label>
            <input
              type="number"
              min="5"
              max="120"
              value={formData.gmailPollMinutes}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  gmailPollMinutes: Number(e.target.value),
                })
              }
              className="w-20 rounded-lg border border-cd-line bg-cd-bg px-2.5 py-1.5 font-mono text-xs text-cd-text outline-none"
            />
          </div>
        </div>
      </section>
    </>
  );
}
