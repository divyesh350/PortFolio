import { type JarvisBannerNotice } from "@/components/jarvis/jarvis-hud-nav";
import type {
  AgentSpecDto,
  ConnectedToolDto,
  ProviderModelGroupDto,
} from "@/components/jarvis/types";
import {
  ADMIN_ASSISTANT_NAME_UPDATED_EVENT,
  resolveAssistantName,
} from "@/lib/assistant-name";
import { voiceClient } from "@/lib/voice-client";
import {
  DEFAULT_FALLBACK_CONFIG,
  type VoiceHealthResponse,
  type VoiceInfo,
} from "@/lib/voice-provider";
import { useCallback, useEffect, useState } from "react";
import { DEFAULT_SETTINGS, SecretItem, SettingsData } from "./settings-model";

export function useSettingsWorkspace() {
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
  const [voiceCatalog, setVoiceCatalog] = useState<VoiceInfo[]>([]);
  const [voiceCatalogError, setVoiceCatalogError] = useState<string | null>(
    null,
  );
  const [voiceTesting, setVoiceTesting] = useState(false);
  const [decisionHealth, setDecisionHealth] = useState<Record<
    string,
    boolean
  > | null>(null);
  const [llmHealth, setLlmHealth] = useState<
    {
      provider: string;
      ok: number;
      err: number;
      latencyMs: number;
      healthy: boolean;
    }[]
  >([]);
  const [llmHealthStatus, setLlmHealthStatus] = useState<
    "loading" | "ok" | "error"
  >("loading");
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
      admin_email_mismatch: "Google account email does not match ADMIN_EMAIL.",
      session_required: "Sign in to JARVIS before connecting Google Workspace.",
      session_not_owner:
        "Only the workspace owner can connect Google Workspace.",
      workspace_scopes_missing:
        "Google did not grant Workspace access. Reconnect and select the services you need.",
      workspace_token_save_failed:
        "Google OAuth succeeded, but saving Workspace tokens failed.",
    };
    return {
      tone: "bad",
      text: msgMap[oauthErr] || `Google OAuth error: ${oauthErr}`,
    };
  });

  const loadVoiceCatalog = useCallback(async () => {
    try {
      const voices = await voiceClient.listVoices();
      setVoiceCatalog(voices);
      setVoiceCatalogError(null);
    } catch (err) {
      setVoiceCatalog([]);
      setVoiceCatalogError(
        err instanceof Error
          ? err.message
          : "Could not load voices. Edge TTS still works without API keys.",
      );
    }
  }, []);

  const loadAll = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const [setRes, toolsRes, secRes, amRes, gmRes, vhRes, dhRes, lhRes] =
          await Promise.all([
            fetch("/api/jarvis/settings", { signal, cache: "no-store" }),
            fetch("/api/jarvis/tools", { signal, cache: "no-store" }),
            fetch("/api/settings/secrets", { signal, cache: "no-store" }),
            fetch("/api/jarvis/agents-and-models", {
              signal,
              cache: "no-store",
            }),
            fetch("/api/jarvis/gmail/attention", { signal, cache: "no-store" }),
            fetch("/api/voice/health", { signal, cache: "no-store" }),
            fetch("/api/settings/decision-health", {
              signal,
              cache: "no-store",
            }),
            fetch("/api/settings/llm-health", {
              signal,
              cache: "no-store",
            }),
          ]);
        if (signal?.aborted) return;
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
            decisionIntelligence: {
              ...prev.decisionIntelligence,
              ...(data.decisionIntelligence ?? {}),
            },
            swarm: {
              ...prev.swarm,
              ...(data.swarm ?? {}),
            },
          }));
        }
        if (dhRes.ok) {
          const dh = (await dhRes.json()) as {
            providers?: Record<string, boolean>;
          };
          setDecisionHealth(dh.providers ?? null);
        }
        if (lhRes.ok) {
          const lh = (await lhRes.json()) as {
            providers?: {
              provider: string;
              ok: number;
              err: number;
              latencyMs: number;
              healthy: boolean;
            }[];
          };
          setLlmHealth(Array.isArray(lh.providers) ? lh.providers : []);
          setLlmHealthStatus("ok");
        } else {
          setLlmHealthStatus("error");
        }
        if (vhRes.ok) {
          setVoiceHealth((await vhRes.json()) as VoiceHealthResponse);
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
        await loadVoiceCatalog();
      } catch {
        if (!signal?.aborted)
          setNotice({ tone: "bad", text: "Failed to load settings." });
      }
    },
    [loadVoiceCatalog],
  );

  useEffect(() => {
    const controller = new AbortController();
    queueMicrotask(() => {
      if (!controller.signal.aborted) void loadAll(controller.signal);
    });
    return () => controller.abort();
  }, [loadAll]);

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
        const cleanName = resolveAssistantName(formData.assistantName);
        if (typeof window !== "undefined") {
          window.dispatchEvent(
            new CustomEvent(ADMIN_ASSISTANT_NAME_UPDATED_EVENT, {
              detail: { assistantName: cleanName },
            }),
          );
        }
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

  const [channelBusy, setChannelBusy] = useState(false);
  const [connectionResult, setConnectionResult] = useState("");
  async function checkConnection(
    action: "status" | "connect" | "send" | "unlink" | "workspace",
  ) {
    if (
      action === "connect" &&
      !window.confirm(
        "Replace this Telegram bot’s existing webhook with JARVIS?",
      )
    )
      return;
    setChannelBusy(true);
    setConnectionResult("");
    try {
      const response = await fetch(
        action === "workspace"
          ? "/api/jarvis/workspace/check"
          : "/api/telegram/" + (action === "send" ? "test" : action),
        {
          method:
            action === "workspace" || action === "status" ? "GET" : "POST",
          cache: "no-store",
        },
      );
      const data = await response.json();
      if (!response.ok || data.error)
        throw new Error(
          typeof data.detail === "string"
            ? data.detail
            : data.error || "Connection check failed.",
        );
      if (action === "workspace") {
        setConnectionResult(
          Object.entries(data.checks)
            .map(([name, status]) => name + " · " + status)
            .join(" / ") +
            (data.checks?.Tasks === "HTTP 403"
              ? " — Google Tasks returned HTTP 403. Gmail and Calendar can still be OK. Enable the Tasks API, confirm the tasks scope, or reconnect if the token expired."
              : Object.values(data.checks).some((value) => value !== "OK")
                ? " — Enable the affected API and reconnect to grant access."
                : ""),
        );
      } else if (action === "status") {
        setConnectionResult(
          "@" +
            data.bot.username +
            (data.verifiedAt
              ? " · Verified " + new Date(data.verifiedAt).toLocaleString()
              : " · Unverified") +
            " · " +
            (data.private ? "Private chat" : "Use a private chat") +
            " · " +
            (data.webhook ? "Webhook registered" : "Webhook not connected") +
            " · " +
            data.pending +
            " pending" +
            (data.lastError
              ? " · Telegram recorded a delivery error. Check webhook access."
              : ""),
        );
      } else
        setConnectionResult(
          action === "send"
            ? "Reply with the /verify command in Telegram within 5 minutes, then check status here."
            : action === "unlink"
              ? "Unlinked."
              : "Webhook registered. Send /status to your bot to check delivery.",
        );
    } catch (error) {
      setConnectionResult(
        error instanceof Error ? error.message : "Connection unavailable.",
      );
    } finally {
      setChannelBusy(false);
    }
  }

  const filteredSecrets =
    secretCategory === "all"
      ? secrets
      : secrets.filter((s) => s.category === secretCategory);

  const configuredProviders = providers.filter((p) => p.configured);

  return {
    notice,
    setNotice,
    setSecretCategory,
    secretCategory,
    filteredSecrets,
    secretDrafts,
    setSecretDrafts,
    secretBusy,
    handleSaveSecret,
    handleTestSecret,
    handleDeleteSecret,
    handleSubmit,
    formData,
    setFormData,
    agents,
    configuredProviders,
    gmailConnected,
    gmailEmail,
    gmailLastSyncAt,
    googleServices,
    channelBusy,
    checkConnection,
    connectionResult,
    connectors,
    loadAll,
    voiceTesting,
    setVoiceTesting,
    voiceCatalog,
    voiceCatalogError,
    voiceHealth,
    decisionHealth,
    llmHealth,
    llmHealthStatus,
    saving,
  };
}
export type SettingsWorkspace = ReturnType<typeof useSettingsWorkspace>;
