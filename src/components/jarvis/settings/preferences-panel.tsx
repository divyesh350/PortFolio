import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { Bell, Palette, RefreshCw } from "lucide-react";
import { SpatialThemeSwitcher } from "@/components/jarvis/spatial/primitives/theme-switcher";
import { useIsSpatial } from "@/components/jarvis/spatial/use-is-spatial";
import type { SettingsWorkspace } from "./use-settings-workspace";
export default function PreferencesPanel({
  setNotice,
  formData,
  setFormData,
}: SettingsWorkspace) {
  const isSpatial = useIsSpatial();
  return (
    <>
      {isSpatial ? (
        <section className="jv-d2 mb-4 rounded-2xl p-5">
          <h2 className="mb-1 flex items-center gap-2 font-mono text-3xs tracking-label text-jv-muted uppercase">
            <Palette className="size-3.5" aria-hidden="true" />
            Appearance &amp; Material Depth
          </h2>
          <p className="mb-4 text-xs text-jv-muted">
            Choose Light, Dark, or follow your system preference. Opaque mode
            replaces translucent blur with solid elevated surfaces.
          </p>
          <SpatialThemeSwitcher />
        </section>
      ) : null}
      <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <Bell className="size-3.5" aria-hidden="true" />
              Proactive Briefings, Timezone &amp; Quiet Hours
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Configure your primary timezone for Life OS deadlines, opt-in
              daily briefings, job follow-up nudges, and Do-Not-Disturb windows.
            </p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={async () => {
              try {
                const res = await fetch(
                  "/api/jarvis/proactive/run?force=true",
                  {
                    method: "POST",
                  },
                );
                if (res.ok) {
                  const data = (await res.json()) as {
                    created?: number;
                    notifications?: Array<{ title?: string }>;
                  };
                  setNotice({
                    tone: "ok",
                    text: `Proactive pass checked cleanly (${data.created ?? 0} new notification${data.created === 1 ? "" : "s"}).`,
                  });
                } else {
                  setNotice({ tone: "bad", text: "Proactive check failed." });
                }
              } catch {
                setNotice({
                  tone: "bad",
                  text: "Could not run proactive check.",
                });
              }
            }}
          >
            <RefreshCw className="size-3.5" aria-hidden="true" />
            <span>Run Briefing Check</span>
          </Button>
        </div>

        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Primary Timezone (IANA)
            </label>
            <select
              value={formData.primaryTimezone}
              onChange={(e) =>
                setFormData({ ...formData, primaryTimezone: e.target.value })
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            >
              <option value="Asia/Kolkata">Asia/Kolkata (IST)</option>
              <option value="America/Los_Angeles">
                America/Los_Angeles (PT)
              </option>
              <option value="America/New_York">America/New_York (ET)</option>
              <option value="Europe/London">Europe/London (UK)</option>
              <option value="Asia/Singapore">Asia/Singapore (SGT)</option>
              <option value="UTC">UTC</option>
            </select>
          </div>
          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Daily Briefing Time
            </label>
            <input
              type="time"
              value={formData.proactiveBriefingTime}
              onChange={(e) =>
                setFormData({
                  ...formData,
                  proactiveBriefingTime: e.target.value,
                })
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Quiet Hours Start
            </label>
            <input
              type="time"
              value={formData.quietHoursStart}
              onChange={(e) =>
                setFormData({ ...formData, quietHoursStart: e.target.value })
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            />
          </div>
          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Quiet Hours End
            </label>
            <input
              type="time"
              value={formData.quietHoursEnd}
              onChange={(e) =>
                setFormData({ ...formData, quietHoursEnd: e.target.value })
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            />
          </div>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 border-t border-cd-line pt-4 sm:grid-cols-2 lg:grid-cols-3">
          <label className="flex items-center gap-2.5 text-xs text-cd-text">
            <Switch
              checked={formData.proactiveBriefingEnabled}
              onCheckedChange={(checked) =>
                setFormData({
                  ...formData,
                  proactiveBriefingEnabled: checked,
                })
              }
            />
            <span>Morning briefing summaries</span>
          </label>
          <label className="flex items-center gap-2.5 text-xs text-cd-text">
            <Switch
              checked={formData.proactiveOverdueNudgeEnabled}
              onCheckedChange={(checked) =>
                setFormData({
                  ...formData,
                  proactiveOverdueNudgeEnabled: checked,
                })
              }
            />
            <span>Overdue task &amp; reminder nudges</span>
          </label>
          <label className="flex items-center gap-2.5 text-xs text-cd-text">
            <Switch
              checked={formData.proactiveJobFollowupEnabled}
              onCheckedChange={(checked) =>
                setFormData({
                  ...formData,
                  proactiveJobFollowupEnabled: checked,
                })
              }
            />
            <span>Job application follow-up alerts</span>
          </label>
          <label className="flex items-center gap-2.5 text-xs text-cd-text">
            <Switch
              checked={formData.quietHoursEnabled}
              onCheckedChange={(checked) =>
                setFormData({ ...formData, quietHoursEnabled: checked })
              }
            />
            <span>Enforce quiet hours</span>
          </label>
          <label className="flex items-center gap-2.5 text-xs text-cd-text">
            <Switch
              checked={formData.proactiveTelegramEnabled}
              onCheckedChange={(checked) =>
                setFormData({
                  ...formData,
                  proactiveTelegramEnabled: checked,
                })
              }
            />
            <span>Relay proactive alerts to Telegram</span>
          </label>
        </div>
      </section>
    </>
  );
}
