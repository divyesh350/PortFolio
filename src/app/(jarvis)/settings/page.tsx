/**
 * @file page.tsx
 * @description JARVIS Settings — monochrome Command Deck control console for
 *              voice, personality, orchestration, and live integration health.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import { Save } from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { PageHeader } from "@/components/admin/page-header";
import type { ConnectedToolDto } from "@/components/jarvis/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";

interface SettingsData {
  assistantName: string;
  activeVoiceProvider: string;
  activeVoiceId: string;
  voiceCallAutoSend: boolean;
  orchestrationMode: string;
  maxParallelAgents: number;
  ragTopK: number;
  behaviorStyleTone: string;
  behaviorWarmth: string;
  behaviorEnthusiasm: string;
  behaviorEmoji: string;
  behaviorVisualAnswers: string;
  behaviorHeadersLists: string;
  voiceEngineMode: string;
  liveVoiceStandbySec: number;
  runtimePreset: string;
  wikiAutoCompileEnabled: boolean;
  tier1FastReadsEnabled: boolean;
}

const DEFAULT_SETTINGS: SettingsData = {
  assistantName: "JARVIS",
  activeVoiceProvider: "edge",
  activeVoiceId: "",
  voiceCallAutoSend: true,
  orchestrationMode: "auto",
  maxParallelAgents: 4,
  ragTopK: 4,
  behaviorStyleTone: "efficient",
  behaviorWarmth: "default",
  behaviorEnthusiasm: "default",
  behaviorEmoji: "default",
  behaviorVisualAnswers: "default",
  behaviorHeadersLists: "default",
  voiceEngineMode: "classic",
  liveVoiceStandbySec: 25,
  runtimePreset: "auto",
  wikiAutoCompileEnabled: true,
  tier1FastReadsEnabled: true,
};

export default function SettingsPage() {
  const [saving, setSaving] = useState(false);
  const [formData, setFormData] = useState<SettingsData>(DEFAULT_SETTINGS);
  const [connectors, setConnectors] = useState<ConnectedToolDto[]>([]);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(null);

  const loadAll = useCallback(async () => {
    try {
      const [setRes, toolsRes] = await Promise.all([
        fetch("/api/jarvis/settings", { cache: "no-store" }),
        fetch("/api/jarvis/tools", { cache: "no-store" }),
      ]);
      if (setRes.ok) {
        const data = (await setRes.json()) as Partial<SettingsData>;
        setFormData((prev) => ({
          ...prev,
          ...data,
          activeVoiceId: data.activeVoiceId ?? "",
        }));
      }
      if (toolsRes.ok) {
        const t = (await toolsRes.json()) as {
          connectors?: ConnectedToolDto[];
        };
        if (Array.isArray(t.connectors)) setConnectors(t.connectors);
      }
    } catch {
      setNotice({ tone: "bad", text: "Failed to load settings." });
    }
  }, []);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/jarvis/settings", { cache: "no-store" }),
      fetch("/api/jarvis/tools", { cache: "no-store" }),
    ])
      .then(async ([setRes, toolsRes]) => {
        if (!active) return;
        if (setRes.ok) {
          const data = (await setRes.json()) as Partial<SettingsData>;
          setFormData((prev) => ({
            ...prev,
            ...data,
            activeVoiceId: data.activeVoiceId ?? "",
          }));
        }
        if (toolsRes.ok) {
          const t = (await toolsRes.json()) as {
            connectors?: ConnectedToolDto[];
          };
          if (Array.isArray(t.connectors)) setConnectors(t.connectors);
        }
      })
      .catch(() => {
        if (active)
          setNotice({ tone: "bad", text: "Failed to load settings." });
      });
    return () => {
      active = false;
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);

    try {
      const res = await fetch("/api/jarvis/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(formData),
      });

      if (res.ok) {
        setNotice({ tone: "ok", text: "Settings saved." });
        await loadAll();
      } else {
        setNotice({ tone: "bad", text: "Failed to save settings." });
      }
    } catch {
      setNotice({ tone: "bad", text: "Network error saving settings." });
    } finally {
      setSaving(false);
    }
  };

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Control Console"
        title="Settings & Integrations"
        description="Configure assistant persona, voice engine, orchestration limits, and inspect live connector states."
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Live Connectors Health */}
        {connectors.length > 0 ? (
          <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
            <h2 className="mb-3 font-mono text-3xs tracking-label text-cd-muted uppercase">
              Environment Integrations (read from .env &amp; DB)
            </h2>
            <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
              {connectors.map((c) => (
                <div
                  key={c.id}
                  className="flex items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2"
                >
                  <div className="min-w-0">
                    <div className="truncate text-xs font-medium text-cd-text">
                      {c.name}
                    </div>
                    <div className="truncate font-mono text-3xs text-cd-muted">
                      {c.healthDetail}
                    </div>
                  </div>
                  <Badge
                    dot
                    tone={
                      c.status === "connected" || c.status === "running"
                        ? "ok"
                        : c.status === "degraded"
                          ? "signal"
                          : "default"
                    }
                  >
                    {c.status}
                  </Badge>
                </div>
              ))}
            </div>
          </section>
        ) : null}

        {/* Assistant & Voice */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
          <h2 className="mb-4 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Assistant &amp; Voice
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Assistant Name
              </label>
              <input
                type="text"
                value={formData.assistantName}
                onChange={(e) =>
                  setFormData({ ...formData, assistantName: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Voice Provider
              </label>
              <select
                value={formData.activeVoiceProvider}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    activeVoiceProvider: e.target.value,
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="edge">Edge TTS</option>
                <option value="murf">Murf</option>
                <option value="kokoro">Kokoro (Local)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Voice Engine Mode
              </label>
              <select
                value={formData.voiceEngineMode}
                onChange={(e) =>
                  setFormData({ ...formData, voiceEngineMode: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="classic">Classic</option>
                <option value="gemini_live">Gemini Live</option>
                <option value="local_kokoro">Local Kokoro</option>
              </select>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-cd-line pt-4">
            <div className="flex items-center gap-3">
              <Switch
                checked={formData.voiceCallAutoSend}
                onCheckedChange={(checked) =>
                  setFormData({ ...formData, voiceCallAutoSend: checked })
                }
                aria-label="Auto-send voice calls"
              />
              <span className="text-xs text-cd-text">
                Auto-send voice turns on silence
              </span>
            </div>
            <div className="flex items-center gap-2">
              <label className="font-mono text-3xs text-cd-muted uppercase">
                Standby (sec)
              </label>
              <input
                type="number"
                min="5"
                max="120"
                value={formData.liveVoiceStandbySec}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    liveVoiceStandbySec: Number(e.target.value),
                  })
                }
                className="w-20 rounded-lg border border-cd-line bg-cd-bg px-2.5 py-1.5 font-mono text-xs text-cd-text outline-none"
              />
            </div>
          </div>
        </section>

        {/* Behavior */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
          <h2 className="mb-4 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Behavior &amp; Personality
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-3">
            {[
              {
                label: "Style Tone",
                key: "behaviorStyleTone" as const,
                options: [
                  ["efficient", "Efficient"],
                  ["professional", "Professional"],
                  ["candid", "Candid"],
                  ["strict_coach", "Strict Coach"],
                  ["friendly", "Friendly"],
                  ["technical", "Technical"],
                ],
              },
              {
                label: "Warmth",
                key: "behaviorWarmth" as const,
                options: [
                  ["default", "Default"],
                  ["more", "More"],
                  ["less", "Less"],
                ],
              },
              {
                label: "Enthusiasm",
                key: "behaviorEnthusiasm" as const,
                options: [
                  ["default", "Default"],
                  ["more", "More"],
                  ["less", "Less"],
                ],
              },
              {
                label: "Emoji Usage",
                key: "behaviorEmoji" as const,
                options: [
                  ["default", "Default"],
                  ["more", "More"],
                  ["none", "None"],
                ],
              },
              {
                label: "Visual Answers",
                key: "behaviorVisualAnswers" as const,
                options: [
                  ["default", "Default"],
                  ["more", "More"],
                  ["minimal", "Minimal"],
                ],
              },
              {
                label: "Headers & Lists",
                key: "behaviorHeadersLists" as const,
                options: [
                  ["default", "Default"],
                  ["structured", "Structured"],
                  ["prose", "Prose"],
                ],
              },
            ].map((field) => (
              <div key={field.key}>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  {field.label}
                </label>
                <select
                  value={formData[field.key]}
                  onChange={(e) =>
                    setFormData({ ...formData, [field.key]: e.target.value })
                  }
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  {field.options.map(([val, text]) => (
                    <option key={val} value={val}>
                      {text}
                    </option>
                  ))}
                </select>
              </div>
            ))}
          </div>
        </section>

        {/* Orchestration & Brain */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
          <h2 className="mb-4 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Orchestration &amp; Brain RAG
          </h2>
          <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 md:grid-cols-4">
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Orchestration
              </label>
              <select
                value={formData.orchestrationMode}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    orchestrationMode: e.target.value,
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="auto">Auto</option>
                <option value="sequential">Sequential</option>
                <option value="parallel">Parallel</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Runtime Preset
              </label>
              <select
                value={formData.runtimePreset}
                onChange={(e) =>
                  setFormData({ ...formData, runtimePreset: e.target.value })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="auto">Auto</option>
                <option value="fast">Fast</option>
                <option value="deep">Deep</option>
                <option value="code">Code</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Max Parallel Agents
              </label>
              <input
                type="number"
                min="1"
                max="10"
                value={formData.maxParallelAgents}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    maxParallelAgents: Number(e.target.value),
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                RAG Top K
              </label>
              <input
                type="number"
                min="1"
                max="20"
                value={formData.ragTopK}
                onChange={(e) =>
                  setFormData({ ...formData, ragTopK: Number(e.target.value) })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
            </div>
          </div>

          <div className="mt-4 flex flex-wrap gap-6 border-t border-cd-line pt-4">
            <label className="flex items-center gap-3 text-xs text-cd-text">
              <Switch
                checked={formData.wikiAutoCompileEnabled}
                onCheckedChange={(checked) =>
                  setFormData({ ...formData, wikiAutoCompileEnabled: checked })
                }
              />
              <span>Auto-compile Obsidian living wiki</span>
            </label>
            <label className="flex items-center gap-3 text-xs text-cd-text">
              <Switch
                checked={formData.tier1FastReadsEnabled}
                onCheckedChange={(checked) =>
                  setFormData({ ...formData, tier1FastReadsEnabled: checked })
                }
              />
              <span>Tier-1 deterministic fast reads</span>
            </label>
          </div>
        </section>

        <div className="flex justify-end">
          <Button type="submit" variant="primary" size="lg" disabled={saving}>
            <Save className="size-4" aria-hidden="true" />
            <span>{saving ? "Saving…" : "Save Settings"}</span>
          </Button>
        </div>
      </form>
    </JarvisPageShell>
  );
}
