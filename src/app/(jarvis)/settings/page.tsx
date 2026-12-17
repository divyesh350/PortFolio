/**
 * @file page.tsx
 * @description JARVIS Settings — Encrypted API Keys Vault, Multi-Agent Model
 *              Matrix, Google Workspace / Gmail Monitor, Browser Default, and Voice.
 */

"use client";

import { useState, useEffect, useCallback } from "react";
import {
  Bell,
  Check,
  KeyRound,
  Mail,
  RefreshCw,
  Save,
  Trash2,
  Volume2,
  Zap,
} from "lucide-react";
import {
  JarvisPageShell,
  JarvisStatusBanner,
  type JarvisBannerNotice,
} from "@/components/jarvis/jarvis-hud-nav";
import { PageHeader } from "@/components/admin/page-header";
import type {
  AgentSpecDto,
  ConnectedToolDto,
  ProviderModelGroupDto,
} from "@/components/jarvis/types";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { VoiceProviderSelector } from "@/components/jarvis/voice/voice-provider-selector";
import { voiceClient } from "@/lib/voice-client";
import {
  DEFAULT_FALLBACK_CONFIG,
  type FallbackConfig,
  type VoiceHealthResponse,
  type VoiceInfo,
  type VoiceProviderName,
  type VoiceUsageResponse,
} from "@/lib/voice-provider";
import { SPEECH_LOCALE_OPTIONS } from "@/lib/speech-locale";

interface SecretItem {
  keyName: string;
  envName: string;
  category: string;
  label: string;
  hint: string;
  testable: boolean;
  configured: boolean;
  source: "db" | "env" | "none";
  lastFour: string | null;
  lastTestStatus: string | null;
}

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
  llmRotationPolicy: string;
  agentModelOverrides: Record<string, { provider?: string; model?: string }>;
  gmailMonitorEnabled: boolean;
  gmailPollMinutes: number;
  requireApprovalForCrud: boolean;
  defaultBrowserProvider: string;
  primaryTimezone: string;
  quietHoursEnabled: boolean;
  quietHoursStart: string;
  quietHoursEnd: string;
  proactiveBriefingEnabled: boolean;
  proactiveBriefingTime: string;
  proactiveOverdueNudgeEnabled: boolean;
  proactiveJobFollowupEnabled: boolean;
  proactiveTelegramEnabled: boolean;
  googleConnectedEmail?: string | null;
  murfMonthlyCharCap: number;
  reserveMurfForLiveCall: boolean;
  pairedEdgeVoiceId: string;
  voiceFallbackConfig: FallbackConfig;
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
  llmRotationPolicy: "free_first_best",
  agentModelOverrides: {},
  gmailMonitorEnabled: false,
  gmailPollMinutes: 15,
  requireApprovalForCrud: true,
  defaultBrowserProvider: "ask",
  primaryTimezone: "Asia/Kolkata",
  quietHoursEnabled: true,
  quietHoursStart: "22:30",
  quietHoursEnd: "07:30",
  proactiveBriefingEnabled: true,
  proactiveBriefingTime: "08:30",
  proactiveOverdueNudgeEnabled: true,
  proactiveJobFollowupEnabled: true,
  proactiveTelegramEnabled: true,
  murfMonthlyCharCap: 100000,
  reserveMurfForLiveCall: false,
  pairedEdgeVoiceId: "en-US-ChristopherNeural",
  voiceFallbackConfig: DEFAULT_FALLBACK_CONFIG,
};

const SECRET_CATEGORIES = [
  { id: "all", label: "All Keys" },
  { id: "llm", label: "AI / LLM" },
  { id: "research", label: "Research & Search" },
  { id: "browser", label: "Browser Cloud" },
  { id: "voice", label: "Voice" },
  { id: "workspace", label: "Google OAuth" },
  { id: "channels", label: "Telegram" },
  { id: "storage", label: "Backblaze B2" },
] as const;

export default function SettingsPage() {
  const [saving, setSaving] = useState(false);
  const [formData, setFormData] = useState<SettingsData>(DEFAULT_SETTINGS);
  const [connectors, setConnectors] = useState<ConnectedToolDto[]>([]);
  const [secrets, setSecrets] = useState<SecretItem[]>([]);
  const [secretCategory, setSecretCategory] = useState<string>("all");
  const [secretDrafts, setSecretDrafts] = useState<Record<string, string>>({});
  const [secretBusy, setSecretBusy] = useState<string | null>(null);
  const [agents, setAgents] = useState<AgentSpecDto[]>([]);
  const [providers, setProviders] = useState<ProviderModelGroupDto[]>([]);
  const [voiceHealth, setVoiceHealth] = useState<VoiceHealthResponse | null>(
    null,
  );
  const [voiceUsage, setVoiceUsage] = useState<VoiceUsageResponse | null>(null);
  const [fishVoices, setFishVoices] = useState<VoiceInfo[]>([]);
  const [elevenVoices, setElevenVoices] = useState<VoiceInfo[]>([]);
  const [voiceListErrors, setVoiceListErrors] = useState<{
    fish?: string;
    eleven?: string;
  }>({});
  const [voiceTesting, setVoiceTesting] = useState(false);
  const [gmailConnected, setGmailConnected] = useState(false);
  const [gmailEmail, setGmailEmail] = useState<string | null>(null);
  const [googleServices, setGoogleServices] = useState<{
    profile?: boolean;
    gmailRead?: boolean;
    gmailCompose?: boolean;
    calendar?: boolean;
    tasks?: boolean;
  } | null>(null);
  const [gmailLastSyncAt, setGmailLastSyncAt] = useState<string | null>(null);
  const [notice, setNotice] = useState<JarvisBannerNotice | null>(() => {
    if (typeof window === "undefined") return null;
    const oauthErr = new URLSearchParams(window.location.search).get("error");
    if (!oauthErr) return null;
    const msgMap: Record<string, string> = {
      oauth_state_invalid:
        "Google OAuth state expired or invalid — please try connecting again.",
      oauth_failed:
        "Google OAuth failed — verify GOOGLE_CLIENT_ID, GOOGLE_CLIENT_SECRET, and GOOGLE_REDIRECT_URI.",
      unauthorized_email: "Google account email does not match ADMIN_EMAIL.",
      workspace_token_save_failed:
        "Google OAuth succeeded, but saving Workspace tokens failed.",
    };
    return {
      tone: "bad",
      text: msgMap[oauthErr] || `Google OAuth error: ${oauthErr}`,
    };
  });

  const loadProviderVoiceLists = useCallback(async () => {
    const errors: { fish?: string; eleven?: string } = {};
    try {
      setFishVoices(await voiceClient.listVoices("fish-audio"));
    } catch (err) {
      errors.fish =
        err instanceof Error
          ? err.message
          : "Could not load Fish Audio voices (check API key).";
      setFishVoices([]);
    }
    try {
      setElevenVoices(await voiceClient.listVoices("elevenlabs"));
    } catch (err) {
      errors.eleven =
        err instanceof Error
          ? err.message
          : "Could not load ElevenLabs voices (check API key).";
      setElevenVoices([]);
    }
    setVoiceListErrors(errors);
  }, []);

  const loadAll = useCallback(async () => {
    try {
      const [setRes, toolsRes, secRes, amRes, gmRes, vhRes, vuRes] =
        await Promise.all([
          fetch("/api/jarvis/settings", { cache: "no-store" }),
          fetch("/api/jarvis/tools", { cache: "no-store" }),
          fetch("/api/settings/secrets", { cache: "no-store" }),
          fetch("/api/jarvis/agents-and-models", { cache: "no-store" }),
          fetch("/api/jarvis/gmail/attention", { cache: "no-store" }),
          fetch("/api/voice/health", { cache: "no-store" }),
          fetch("/api/voice/usage", { cache: "no-store" }),
        ]);
      if (setRes.ok) {
        const data = (await setRes.json()) as Partial<SettingsData>;
        setFormData((prev) => ({
          ...prev,
          ...data,
          activeVoiceId: data.activeVoiceId ?? "",
          agentModelOverrides: data.agentModelOverrides ?? {},
          voiceFallbackConfig: {
            ...DEFAULT_FALLBACK_CONFIG,
            ...(data.voiceFallbackConfig ?? prev.voiceFallbackConfig),
            liveCall: {
              ...DEFAULT_FALLBACK_CONFIG.liveCall!,
              ...prev.voiceFallbackConfig.liveCall,
              ...data.voiceFallbackConfig?.liveCall,
            },
          },
        }));
      }
      if (vhRes.ok) {
        setVoiceHealth((await vhRes.json()) as VoiceHealthResponse);
      }
      if (vuRes.ok) {
        setVoiceUsage((await vuRes.json()) as VoiceUsageResponse);
      }
      if (toolsRes.ok) {
        const t = (await toolsRes.json()) as {
          connectors?: ConnectedToolDto[];
        };
        if (Array.isArray(t.connectors)) setConnectors(t.connectors);
      }
      if (secRes.ok) {
        const s = (await secRes.json()) as { keys?: SecretItem[] };
        if (Array.isArray(s.keys)) setSecrets(s.keys);
      }
      if (amRes.ok) {
        const am = (await amRes.json()) as {
          agents?: AgentSpecDto[];
          providers?: ProviderModelGroupDto[];
        };
        if (Array.isArray(am.agents)) setAgents(am.agents);
        if (Array.isArray(am.providers)) setProviders(am.providers);
      }
      if (gmRes.ok) {
        const gm = (await gmRes.json()) as {
          connected?: boolean;
          email?: string | null;
          lastSyncAt?: string | null;
          services?: {
            profile?: boolean;
            gmailRead?: boolean;
            gmailCompose?: boolean;
            calendar?: boolean;
            tasks?: boolean;
          };
        };
        setGmailConnected(Boolean(gm.connected));
        setGmailEmail(gm.email ?? null);
        setGoogleServices(gm.services ?? null);
        setGmailLastSyncAt(gm.lastSyncAt ?? null);
      }
      await loadProviderVoiceLists();
    } catch {
      setNotice({ tone: "bad", text: "Failed to load settings." });
    }
  }, [loadProviderVoiceLists]);

  useEffect(() => {
    let active = true;
    Promise.all([
      fetch("/api/jarvis/settings", { cache: "no-store" }),
      fetch("/api/jarvis/tools", { cache: "no-store" }),
      fetch("/api/settings/secrets", { cache: "no-store" }),
      fetch("/api/jarvis/agents-and-models", { cache: "no-store" }),
      fetch("/api/jarvis/gmail/attention", { cache: "no-store" }),
      fetch("/api/voice/health", { cache: "no-store" }),
      fetch("/api/voice/usage", { cache: "no-store" }),
    ])
      .then(async ([setRes, toolsRes, secRes, amRes, gmRes, vhRes, vuRes]) => {
        if (!active) return;
        if (setRes.ok) {
          const data = (await setRes.json()) as Partial<SettingsData>;
          setFormData((prev) => ({
            ...prev,
            ...data,
            activeVoiceId: data.activeVoiceId ?? "",
            agentModelOverrides: data.agentModelOverrides ?? {},
            voiceFallbackConfig: {
              ...DEFAULT_FALLBACK_CONFIG,
              ...(data.voiceFallbackConfig ?? prev.voiceFallbackConfig),
              liveCall: {
                ...DEFAULT_FALLBACK_CONFIG.liveCall!,
                ...prev.voiceFallbackConfig.liveCall,
                ...data.voiceFallbackConfig?.liveCall,
              },
            },
          }));
        }
        if (vhRes.ok) {
          setVoiceHealth((await vhRes.json()) as VoiceHealthResponse);
        }
        if (vuRes.ok) {
          setVoiceUsage((await vuRes.json()) as VoiceUsageResponse);
        }
        if (toolsRes.ok) {
          const t = (await toolsRes.json()) as {
            connectors?: ConnectedToolDto[];
          };
          if (Array.isArray(t.connectors)) setConnectors(t.connectors);
        }
        if (secRes.ok) {
          const s = (await secRes.json()) as { keys?: SecretItem[] };
          if (Array.isArray(s.keys)) setSecrets(s.keys);
        }
        if (amRes.ok) {
          const am = (await amRes.json()) as {
            agents?: AgentSpecDto[];
            providers?: ProviderModelGroupDto[];
          };
          if (Array.isArray(am.agents)) setAgents(am.agents);
          if (Array.isArray(am.providers)) setProviders(am.providers);
        }
        if (gmRes.ok) {
          const gm = (await gmRes.json()) as {
            connected?: boolean;
            email?: string | null;
            lastSyncAt?: string | null;
            services?: {
              profile?: boolean;
              gmailRead?: boolean;
              gmailCompose?: boolean;
              calendar?: boolean;
              tasks?: boolean;
            };
          };
          setGmailConnected(Boolean(gm.connected));
          setGmailEmail(gm.email ?? null);
          setGoogleServices(gm.services ?? null);
          setGmailLastSyncAt(gm.lastSyncAt ?? null);
        }
        await loadProviderVoiceLists();
      })
      .catch(() => {
        if (active)
          setNotice({ tone: "bad", text: "Failed to load settings." });
      });
    return () => {
      active = false;
    };
  }, [loadProviderVoiceLists]);

  const handleSaveSecret = async (keyName: string) => {
    const val = (secretDrafts[keyName] || "").trim();
    if (!val) return;
    setSecretBusy(keyName);
    try {
      const res = await fetch(
        `/api/settings/secrets/${encodeURIComponent(keyName)}`,
        {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ value: val }),
        },
      );
      if (res.ok) {
        const saved = (await res.json().catch(() => ({}))) as {
          keyName?: string;
          configured?: boolean;
          source?: "db" | "env" | "none";
          lastFour?: string | null;
          autoConfiguredAgent?: {
            ok?: boolean;
            provider?: string;
            agentId?: string;
            action?: string;
            detail?: string;
          };
        };
        setSecrets((prev) =>
          prev.map((s) =>
            s.keyName === keyName
              ? {
                  ...s,
                  configured: saved.configured ?? true,
                  source: saved.source ?? "db",
                  lastFour: saved.lastFour ?? val.slice(-4),
                  lastTestStatus: null,
                }
              : s,
          ),
        );
        setSecretDrafts((prev) => ({ ...prev, [keyName]: "" }));
        const auto = saved.autoConfiguredAgent;
        const autoSuffix =
          auto?.ok && auto.agentId
            ? ` · Auto-configured ${auto.provider} Agent ID (${auto.action}): ${auto.agentId}`
            : auto?.action === "error" && auto.detail
              ? ` · Agent auto-discovery note: ${auto.detail}`
              : "";
        setNotice({
          tone: "ok",
          text: `Saved & encrypted '${keyName}' in DB Vault${autoSuffix}`,
        });
        await loadAll();
      } else {
        const err = (await res.json().catch(() => ({}))) as { detail?: string };
        setNotice({
          tone: "bad",
          text: err.detail || `Failed to save '${keyName}'.`,
        });
      }
    } finally {
      setSecretBusy(null);
    }
  };

  const handleTestSecret = async (keyName: string) => {
    setSecretBusy(`test:${keyName}`);
    try {
      const res = await fetch(
        `/api/settings/secrets/${encodeURIComponent(keyName)}/test`,
        { method: "POST" },
      );
      if (res.ok) {
        const data = (await res.json()) as { ok: boolean; detail: string };
        setSecrets((prev) =>
          prev.map((s) =>
            s.keyName === keyName
              ? { ...s, lastTestStatus: data.ok ? "ok" : "error" }
              : s,
          ),
        );
        setNotice({
          tone: data.ok ? "ok" : "bad",
          text: `${keyName}: ${data.detail}`,
        });
        await loadAll();
      }
    } finally {
      setSecretBusy(null);
    }
  };

  const handleDeleteSecret = async (keyName: string) => {
    setSecretBusy(`del:${keyName}`);
    try {
      const res = await fetch(
        `/api/settings/secrets/${encodeURIComponent(keyName)}`,
        { method: "DELETE" },
      );
      if (res.ok) {
        const deleted = (await res.json().catch(() => ({}))) as {
          fallbackSource?: "env" | "none";
        };
        setSecrets((prev) =>
          prev.map((s) =>
            s.keyName === keyName
              ? {
                  ...s,
                  source: deleted.fallbackSource ?? "none",
                  configured: (deleted.fallbackSource ?? "none") !== "none",
                  lastTestStatus: null,
                }
              : s,
          ),
        );
        setNotice({
          tone: "ok",
          text: `Cleared DB override for '${keyName}'.`,
        });
        await loadAll();
      }
    } finally {
      setSecretBusy(null);
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setSaving(true);
    setNotice(null);

    try {
      const res = await fetch("/api/jarvis/settings", {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...formData,
          requireApprovalForCrud: true,
        }),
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

  const filteredSecrets =
    secretCategory === "all"
      ? secrets
      : secrets.filter((s) => s.category === secretCategory);

  const configuredProviders = providers.filter((p) => p.configured);

  return (
    <JarvisPageShell>
      <PageHeader
        eyebrow="JARVIS · Control Console"
        title="Settings, API Keys Vault & Agents"
        description="Store encrypted platform API keys, configure multi-agent model routing, connect Gmail monitoring, and tune voice behavior."
      />

      <JarvisStatusBanner notice={notice} onDismiss={() => setNotice(null)} />

      {/* Encrypted API Keys Vault */}
      <section className="mb-6 rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <KeyRound className="size-3.5" aria-hidden="true" />
              Encrypted API Keys Vault (DB AES-256-GCM + .env fallback)
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Add keys directly from UI to unlock LLM providers, Whisper voice,
              Firecrawl / Google Places research, and Cloud Browsers.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {SECRET_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSecretCategory(cat.id)}
                className={`rounded-full border px-2.5 py-1 font-mono text-3xs uppercase transition-colors ${
                  secretCategory === cat.id
                    ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                    : "border-cd-line bg-cd-bg text-cd-muted hover:text-cd-text"
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredSecrets.map((sec) => (
            <div
              key={sec.keyName}
              className="rounded-lg border border-cd-line bg-cd-bg/65 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-cd-text">
                      {sec.label}
                    </span>
                    <span className="font-mono text-3xs text-cd-faint">
                      {sec.envName}
                    </span>
                  </div>
                  <p className="mt-0.5 text-2xs text-cd-muted">{sec.hint}</p>
                </div>
                <Badge
                  dot
                  tone={
                    sec.source === "db" || sec.source === "env"
                      ? "ok"
                      : "default"
                  }
                >
                  {sec.source === "db"
                    ? `DB ·••${sec.lastFour ?? ""}`
                    : sec.source === "env"
                      ? `.env ·••${sec.lastFour ?? ""}`
                      : "not set"}
                </Badge>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="new-password"
                  value={secretDrafts[sec.keyName] ?? ""}
                  onChange={(e) =>
                    setSecretDrafts((prev) => ({
                      ...prev,
                      [sec.keyName]: e.target.value,
                    }))
                  }
                  placeholder={
                    sec.configured
                      ? `Replace key (ends in ${sec.lastFour ?? "••••"})`
                      : `Paste ${sec.envName}`
                  }
                  className="min-w-0 flex-1 rounded-md border border-cd-line bg-cd-surface px-2.5 py-1.5 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                />
                <button
                  type="button"
                  disabled={
                    !secretDrafts[sec.keyName]?.trim() ||
                    secretBusy === sec.keyName
                  }
                  onClick={() => void handleSaveSecret(sec.keyName)}
                  className="inline-flex items-center gap-1 rounded-md bg-cd-btn-bg px-2.5 py-1.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase disabled:opacity-40"
                >
                  <Check className="size-3" aria-hidden="true" />
                  Save
                </button>
                {sec.testable && sec.configured ? (
                  <button
                    type="button"
                    disabled={secretBusy === `test:${sec.keyName}`}
                    onClick={() => void handleTestSecret(sec.keyName)}
                    className="inline-flex items-center gap-1 rounded-md border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
                  >
                    <Zap className="size-3" aria-hidden="true" />
                    Test
                  </button>
                ) : null}
                {sec.source === "db" ? (
                  <button
                    type="button"
                    title="Remove DB key override"
                    disabled={secretBusy === `del:${sec.keyName}`}
                    onClick={() => void handleDeleteSecret(sec.keyName)}
                    className="rounded-md border border-cd-line p-1.5 text-cd-muted hover:border-cd-bad hover:text-cd-bad"
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              {sec.lastTestStatus ? (
                <div className="mt-1 font-mono text-3xs text-cd-muted">
                  Last check: {sec.lastTestStatus}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </section>

      <form onSubmit={handleSubmit} className="space-y-6">
        {/* Multi-Agent Model Matrix & Browser Default */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
          <h2 className="mb-4 font-mono text-3xs tracking-label text-cd-muted uppercase">
            Multi-Agent Orchestrator &amp; Model Rotation
          </h2>
          <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Auto Model Rotation Policy
              </label>
              <select
                value={formData.llmRotationPolicy}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    llmRotationPolicy: e.target.value,
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="free_first_best">
                  Free-First Best Rotating (Recommended)
                </option>
                <option value="best_quality">
                  Highest Quality First (Includes Paid)
                </option>
              </select>
            </div>

            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Default Browser Runtime
              </label>
              <select
                value={formData.defaultBrowserProvider}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    defaultBrowserProvider: e.target.value,
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                <option value="ask">Ask Each Time (AI Recommends)</option>
                <option value="docker_chromium">Docker Chromium (Local)</option>
                <option value="browserless">Browserless Cloud</option>
                <option value="anchor">Anchor Browser</option>
                <option value="kernel">Kernel Cloud Browser</option>
              </select>
            </div>

            <div className="flex items-center justify-between rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2">
              <div>
                <div className="font-mono text-3xs text-cd-text uppercase">
                  CRUD UI Approval Gate
                </div>
                <div className="text-2xs text-cd-muted">
                  All AI writes require UI approval (locked ON)
                </div>
              </div>
              <Badge tone="ok">Always On</Badge>
            </div>
          </div>

          {agents.length > 0 ? (
            <div className="mt-4 border-t border-cd-line pt-4">
              <div className="mb-2 font-mono text-3xs text-cd-muted uppercase">
                Per-Agent Model Overrides
              </div>
              <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                {agents.map((ag) => {
                  const currentOv = formData.agentModelOverrides[ag.id];
                  const val =
                    currentOv?.provider && currentOv?.model
                      ? `${currentOv.provider}::${currentOv.model}`
                      : "";
                  return (
                    <div
                      key={ag.id}
                      className="flex items-center justify-between gap-2 rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2"
                    >
                      <div className="min-w-0">
                        <div className="truncate text-xs font-medium text-cd-text">
                          {ag.name}
                        </div>
                        <div className="truncate font-mono text-3xs text-cd-muted">
                          {ag.role}
                        </div>
                      </div>
                      <select
                        value={val}
                        onChange={(e) => {
                          const raw = e.target.value;
                          const next = { ...formData.agentModelOverrides };
                          if (!raw) {
                            delete next[ag.id];
                          } else {
                            const [prov, ...rest] = raw.split("::");
                            next[ag.id] = {
                              provider: prov,
                              model: rest.join("::"),
                            };
                          }
                          setFormData({
                            ...formData,
                            agentModelOverrides: next,
                          });
                        }}
                        className="max-w-47.5 rounded-md border border-cd-line bg-cd-surface px-2 py-1 font-mono text-3xs text-cd-text outline-none"
                      >
                        <option value="">Auto (Rotate Free Best)</option>
                        {configuredProviders.map((prov) => (
                          <optgroup key={prov.id} label={prov.label}>
                            {prov.models.map((m) => (
                              <option
                                key={`${m.provider}::${m.modelId}`}
                                value={`${m.provider}::${m.modelId}`}
                              >
                                {m.label}
                              </option>
                            ))}
                          </optgroup>
                        ))}
                      </select>
                    </div>
                  );
                })}
              </div>
            </div>
          ) : null}
        </section>

        {/* Google Workspace & Gmail Monitor */}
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

        {/* Live Connectors Health */}
        {connectors.length > 0 ? (
          <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
            <h2 className="mb-3 font-mono text-3xs tracking-label text-cd-muted uppercase">
              Live Connector Health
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
                <option value="auto">Auto (Fallback Chain)</option>
                <option value="fish-audio">Fish Audio (s3-pro)</option>
                <option value="murf">Murf AI Studio</option>
                <option value="elevenlabs">ElevenLabs</option>
                <option value="openai">OpenAI TTS</option>
                <option value="azure">Azure Neural Speech</option>
                <option value="google">Google Cloud TTS</option>
                <option value="edge">Edge TTS (Free)</option>
                <option value="kokoro">Kokoro (Local WebWorker)</option>
              </select>
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Speech language (STT)
              </label>
              <select
                value={formData.voiceFallbackConfig.speechLocale ?? "en-IN"}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    voiceFallbackConfig: {
                      ...formData.voiceFallbackConfig,
                      speechLocale: e.target.value,
                    },
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              >
                {SPEECH_LOCALE_OPTIONS.map((opt) => (
                  <option key={opt.id} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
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
                <option value="classic">Hybrid (Whisper + Edge TTS)</option>
                <option value="gemini_live">Gemini Live</option>
                <option value="local_kokoro">Local Kokoro</option>
              </select>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-cd-line pt-4">
            <div className="flex flex-wrap items-center gap-6">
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
            </div>
          </div>

          <div className="mt-4 grid gap-3 border-t border-cd-line pt-4 sm:grid-cols-2 lg:grid-cols-3">
            <p className="font-mono text-3xs tracking-label text-cd-muted uppercase sm:col-span-2 lg:col-span-3">
              Live call endpointing (noisy mic / MacBook)
            </p>
            {(
              [
                ["autoSendCapMs", "Auto-send cap (ms)", 400, 3000],
                ["autoSendExtendedMs", "Extended cap (ms)", 400, 3000],
                ["autoSendAbsoluteMs", "Absolute max (ms)", 1000, 5000],
                ["maxUtteranceMs", "Max utterance (ms)", 3000, 60000],
                ["utteranceCeilingMs", "Utterance ceiling (ms)", 5000, 60000],
                ["noCaptionCapMs", "No-caption cap (ms)", 2000, 20000],
                ["bargeInSustainMs", "Barge-in hold (ms)", 120, 1500],
              ] as const
            ).map(([key, label, min, max]) => (
              <div key={key}>
                <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                  {label}
                </label>
                <input
                  type="number"
                  min={min}
                  max={max}
                  value={
                    formData.voiceFallbackConfig.liveCall?.[key] ??
                    DEFAULT_FALLBACK_CONFIG.liveCall![key]
                  }
                  onChange={(e) => {
                    const n = Number(e.target.value);
                    if (!Number.isFinite(n)) return;
                    setFormData({
                      ...formData,
                      voiceFallbackConfig: {
                        ...formData.voiceFallbackConfig,
                        liveCall: {
                          ...(formData.voiceFallbackConfig.liveCall ??
                            DEFAULT_FALLBACK_CONFIG.liveCall!),
                          [key]: n,
                        },
                      },
                    });
                  }}
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                />
              </div>
            ))}
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Barge-in min energy
              </label>
              <input
                type="number"
                min={0.15}
                max={0.8}
                step={0.01}
                value={
                  formData.voiceFallbackConfig.liveCall?.bargeInMinEnergy ??
                  0.32
                }
                onChange={(e) => {
                  const n = Number(e.target.value);
                  if (!Number.isFinite(n)) return;
                  setFormData({
                    ...formData,
                    voiceFallbackConfig: {
                      ...formData.voiceFallbackConfig,
                      liveCall: {
                        ...(formData.voiceFallbackConfig.liveCall ??
                          DEFAULT_FALLBACK_CONFIG.liveCall!),
                        bargeInMinEnergy: n,
                      },
                    },
                  });
                }}
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
            </div>
            <div className="flex items-center gap-3 sm:col-span-2">
              <Switch
                checked={
                  formData.voiceFallbackConfig.liveCall?.micAutoGainControl ??
                  false
                }
                onCheckedChange={(checked) =>
                  setFormData({
                    ...formData,
                    voiceFallbackConfig: {
                      ...formData.voiceFallbackConfig,
                      liveCall: {
                        ...(formData.voiceFallbackConfig.liveCall ??
                          DEFAULT_FALLBACK_CONFIG.liveCall!),
                        micAutoGainControl: checked,
                      },
                    },
                  })
                }
                aria-label="Microphone auto gain control"
              />
              <span className="text-xs text-cd-text">
                Mic auto-gain (off recommended for built-in mics)
              </span>
            </div>
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-4 border-t border-cd-line pt-4">
            <div className="flex flex-wrap items-center gap-6">
              <div className="flex items-center gap-3">
                <Switch
                  checked={formData.voiceFallbackConfig.enabled}
                  onCheckedChange={(checked) =>
                    setFormData({
                      ...formData,
                      voiceFallbackConfig: {
                        ...formData.voiceFallbackConfig,
                        enabled: checked,
                      },
                    })
                  }
                  aria-label="Enable voice provider fallback"
                />
                <span className="text-xs text-cd-text">
                  Automatic provider fallback
                </span>
              </div>
              <div className="flex items-center gap-3">
                <Switch
                  checked={formData.reserveMurfForLiveCall}
                  onCheckedChange={(checked) =>
                    setFormData({
                      ...formData,
                      reserveMurfForLiveCall: checked,
                    })
                  }
                  aria-label="Reserve Murf for live calls"
                />
                <span className="text-xs text-cd-text">
                  Reserve Murf for live calls
                </span>
              </div>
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

          <div className="mt-4 grid grid-cols-1 gap-4 border-t border-cd-line pt-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Fallback Chain Order
              </label>
              <input
                type="text"
                value={formData.voiceFallbackConfig.preferredOrder.join(", ")}
                onChange={(e) => {
                  const list = e.target.value
                    .split(",")
                    .map((s) => s.trim())
                    .filter(Boolean) as VoiceProviderName[];
                  setFormData({
                    ...formData,
                    voiceFallbackConfig: {
                      ...formData.voiceFallbackConfig,
                      preferredOrder:
                        list.length > 0
                          ? list
                          : DEFAULT_FALLBACK_CONFIG.preferredOrder,
                    },
                  });
                }}
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                placeholder="fish-audio, murf, elevenlabs, openai, azure, google, edge-tts"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Paired Edge Fallback Voice
              </label>
              <input
                type="text"
                value={formData.pairedEdgeVoiceId}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    pairedEdgeVoiceId: e.target.value,
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                placeholder="en-US-ChristopherNeural"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Murf Monthly Char Cap
              </label>
              <input
                type="number"
                min="0"
                step="5000"
                value={formData.murfMonthlyCharCap}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    murfMonthlyCharCap: Number(e.target.value),
                  })
                }
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 md:grid-cols-3">
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Fish Audio voice
              </label>
              {fishVoices.length > 0 ? (
                <select
                  value={
                    formData.voiceFallbackConfig.providerVoices?.[
                      "fish-audio"
                    ] ?? ""
                  }
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      voiceFallbackConfig: {
                        ...formData.voiceFallbackConfig,
                        providerVoices: {
                          ...(formData.voiceFallbackConfig.providerVoices ??
                            {}),
                          "fish-audio": e.target.value,
                        },
                      },
                    })
                  }
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="">Account default</option>
                  {fishVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                      {v.language ? ` · ${v.language}` : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={
                    formData.voiceFallbackConfig.providerVoices?.[
                      "fish-audio"
                    ] ?? ""
                  }
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      voiceFallbackConfig: {
                        ...formData.voiceFallbackConfig,
                        providerVoices: {
                          ...(formData.voiceFallbackConfig.providerVoices ??
                            {}),
                          "fish-audio": e.target.value,
                        },
                      },
                    })
                  }
                  placeholder="Fish reference_id (load voices via API key)"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                />
              )}
              {voiceListErrors.fish ? (
                <p className="mt-1 font-mono text-3xs text-cd-muted">
                  {voiceListErrors.fish}
                </p>
              ) : null}
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                Murf default voice ID
              </label>
              <input
                type="text"
                value={formData.voiceFallbackConfig.providerVoices?.murf ?? ""}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    voiceFallbackConfig: {
                      ...formData.voiceFallbackConfig,
                      providerVoices: {
                        ...(formData.voiceFallbackConfig.providerVoices ?? {}),
                        murf: e.target.value,
                      },
                    },
                  })
                }
                placeholder="en-US-ken"
                className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
              />
            </div>
            <div>
              <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
                ElevenLabs voice
              </label>
              {elevenVoices.length > 0 ? (
                <select
                  value={
                    formData.voiceFallbackConfig.providerVoices?.elevenlabs ??
                    ""
                  }
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      voiceFallbackConfig: {
                        ...formData.voiceFallbackConfig,
                        providerVoices: {
                          ...(formData.voiceFallbackConfig.providerVoices ??
                            {}),
                          elevenlabs: e.target.value,
                        },
                      },
                    })
                  }
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                >
                  <option value="">Account default</option>
                  {elevenVoices.map((v) => (
                    <option key={v.id} value={v.id}>
                      {v.name}
                      {v.language ? ` · ${v.language}` : ""}
                    </option>
                  ))}
                </select>
              ) : (
                <input
                  type="text"
                  value={
                    formData.voiceFallbackConfig.providerVoices?.elevenlabs ??
                    ""
                  }
                  onChange={(e) =>
                    setFormData({
                      ...formData,
                      voiceFallbackConfig: {
                        ...formData.voiceFallbackConfig,
                        providerVoices: {
                          ...(formData.voiceFallbackConfig.providerVoices ??
                            {}),
                          elevenlabs: e.target.value,
                        },
                      },
                    })
                  }
                  placeholder="21m00Tcm4TlvDq8ikWAM"
                  className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
                />
              )}
              {voiceListErrors.eleven ? (
                <p className="mt-1 font-mono text-3xs text-cd-muted">
                  {voiceListErrors.eleven}
                </p>
              ) : null}
            </div>
          </div>

          <div className="mt-4 grid grid-cols-1 gap-4 border-t border-cd-line pt-4 md:grid-cols-3">
            <VoiceProviderSelector
              useCase="realtime"
              label="Browser Live Call (Realtime)"
              value={
                formData.voiceFallbackConfig.providerOverrides?.realtime ??
                "auto"
              }
              health={voiceHealth}
              onChange={(prov) =>
                setFormData({
                  ...formData,
                  voiceFallbackConfig: {
                    ...formData.voiceFallbackConfig,
                    providerOverrides: {
                      ...(formData.voiceFallbackConfig.providerOverrides ?? {
                        tts: "auto",
                        streaming: "auto",
                        realtime: "auto",
                        "voice-agent": "auto",
                        stt: "auto",
                      }),
                      realtime: prov,
                    },
                  },
                })
              }
            />
            <VoiceProviderSelector
              useCase="voice-agent"
              label="Recruiter Voice Agent"
              value={
                formData.voiceFallbackConfig.providerOverrides?.[
                  "voice-agent"
                ] ?? "auto"
              }
              health={voiceHealth}
              onChange={(prov) =>
                setFormData({
                  ...formData,
                  voiceFallbackConfig: {
                    ...formData.voiceFallbackConfig,
                    providerOverrides: {
                      ...(formData.voiceFallbackConfig.providerOverrides ?? {
                        tts: "auto",
                        streaming: "auto",
                        realtime: "auto",
                        "voice-agent": "auto",
                        stt: "auto",
                      }),
                      "voice-agent": prov,
                    },
                  },
                })
              }
            />
            <VoiceProviderSelector
              useCase="stt"
              label="Speech-to-Text (STT)"
              value={
                formData.voiceFallbackConfig.providerOverrides?.stt ?? "auto"
              }
              health={voiceHealth}
              onChange={(prov) =>
                setFormData({
                  ...formData,
                  voiceFallbackConfig: {
                    ...formData.voiceFallbackConfig,
                    providerOverrides: {
                      ...(formData.voiceFallbackConfig.providerOverrides ?? {
                        tts: "auto",
                        streaming: "auto",
                        realtime: "auto",
                        "voice-agent": "auto",
                        stt: "auto",
                      }),
                      stt: prov,
                    },
                  },
                })
              }
            />
          </div>

          <div className="mt-4 border-t border-cd-line pt-4">
            <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
              <div className="font-mono text-3xs text-cd-muted uppercase">
                Voice Providers Status (Keys from Encrypted DB Vault · .env
                optional)
              </div>
              <div className="flex flex-wrap items-center gap-2">
                <Button
                  type="button"
                  variant="ghost"
                  size="sm"
                  onClick={() => void loadAll()}
                >
                  <RefreshCw className="size-3.5" aria-hidden="true" />
                  <span>Refresh Health</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={async () => {
                    const out = await voiceClient.autoDiscoverAgents();
                    const summary = Object.values(out.results)
                      .map((r) =>
                        r.ok && r.agentId
                          ? `${r.provider}: ${r.agentId} (${r.action})`
                          : `${r.provider}: ${r.detail || r.action}`,
                      )
                      .join(" · ");
                    setNotice({
                      tone: "ok",
                      text: summary || "Synced agent IDs.",
                    });
                    await loadAll();
                  }}
                >
                  <Zap className="size-3.5" aria-hidden="true" />
                  <span>Sync Agent IDs</span>
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  disabled={voiceTesting}
                  onClick={async () => {
                    setVoiceTesting(true);
                    try {
                      const res = await voiceClient.synthesize({
                        text: "Voice provider abstraction layer is online.",
                      });
                      const blob = new Blob([new Uint8Array(res.audio)], {
                        type: res.contentType,
                      });
                      const url = URL.createObjectURL(blob);
                      const audio = new Audio(url);
                      audio.onended = () => URL.revokeObjectURL(url);
                      await audio.play();
                      setNotice({
                        tone: "ok",
                        text: `Synthesized via ${res.provider} (${res.latencyMs}ms, fallbacks: ${res.fallbackCount}).`,
                      });
                    } catch (err) {
                      setNotice({
                        tone: "bad",
                        text:
                          err instanceof Error
                            ? err.message
                            : "Voice synthesis test failed.",
                      });
                    } finally {
                      setVoiceTesting(false);
                    }
                  }}
                >
                  <Volume2 className="size-3.5" aria-hidden="true" />
                  <span>{voiceTesting ? "Testing…" : "Test Active Voice"}</span>
                </Button>
              </div>
            </div>

            {voiceHealth ? (
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-4">
                {Object.values(voiceHealth.providers).map((p) => {
                  const usage = voiceUsage?.providers?.[p.provider];
                  return (
                    <div
                      key={p.provider}
                      className="rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2"
                    >
                      <div className="flex items-center justify-between gap-2">
                        <span className="font-mono text-xs font-medium text-cd-text">
                          {p.provider}
                        </span>
                        <Badge
                          dot
                          tone={
                            p.healthy
                              ? "ok"
                              : p.configured
                                ? "signal"
                                : "default"
                          }
                        >
                          {p.healthy
                            ? "ready"
                            : p.configured
                              ? "degraded"
                              : "unconfigured"}
                        </Badge>
                      </div>
                      <div className="mt-1 truncate font-mono text-3xs text-cd-muted">
                        {p.secret_source && p.secret_source !== "none"
                          ? `Key: ${p.secret_source.toUpperCase()}`
                          : p.provider === "edge-tts"
                            ? "No key needed"
                            : "Add key in Vault above"}
                        {typeof p.latency_ms === "number"
                          ? ` · ${p.latency_ms}ms`
                          : ""}
                      </div>
                      {usage ? (
                        <div className="mt-0.5 truncate font-mono text-3xs text-cd-muted">
                          {usage.requestsMonth} reqs · {usage.charactersMonth}
                          {usage.monthlyCharCap
                            ? ` / ${usage.monthlyCharCap}`
                            : ""}{" "}
                          chars
                        </div>
                      ) : null}
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
        </section>

        {/* Proactive Assistant, Timezone & Quiet Hours */}
        <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
          <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
            <div>
              <h2 className="flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
                <Bell className="size-3.5" aria-hidden="true" />
                Proactive Briefings, Timezone &amp; Quiet Hours
              </h2>
              <p className="mt-1 text-xs text-cd-muted">
                Configure your primary timezone for Life OS deadlines, opt-in
                daily briefings, job follow-up nudges, and Do-Not-Disturb
                windows.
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
