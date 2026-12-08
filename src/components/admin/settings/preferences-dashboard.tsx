"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  Check,
  Cpu,
  GitBranch,
  Mic,
  Play,
  RefreshCw,
  Sparkles,
  Trash2,
  UserCheck,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ApplyProfileCard } from "@/components/admin/settings/apply-profile-card";
import { BrowserPolicyCard } from "@/components/admin/settings/browser-policy-card";
import { Card } from "@/components/ui/card";
import {
  ALLOWED_PROVIDER_MODELS,
  getRouterDefaultModel,
  type ModelPreferences,
} from "@/server/jarvis/router-config";
import type {
  AiProvider,
  ProviderKeyStatus,
} from "@/server/jarvis/provider-secret-service";
import type { VoiceOption } from "@/server/jarvis/voice-service";
import {
  type MurfMonthlyUsageSummary,
  updateJarvisAssistantNameAction,
  updateJarvisModelPreferencesAction,
  updateJarvisOrchestrationSettingsAction,
  updateJarvisPreferredAddressAction,
  updateJarvisVoiceSettingsAction,
} from "@/server/actions/settings.actions";
import { useAssistantName } from "@/context/assistant-name-context";
import {
  ASSISTANT_NAME_MAX_LENGTH,
  ASSISTANT_NAME_PRESETS,
  DEFAULT_ASSISTANT_NAME,
  resolveAssistantName,
  stripAssistantNameControlAndHtml,
  stripAssistantNameUnsafeChars,
  validateAssistantNameInput,
} from "@/lib/assistant-name";
import type {
  JarvisSettingsRecord,
  OrchestrationMode,
  VoiceProvider,
} from "@/server/jarvis/voice-settings-repository";
import {
  computeMurfQuotaSnapshot,
  CURATED_EDGE_TWIN_VOICES,
  resolveEdgeTwinVoiceId,
} from "@/server/jarvis/voice/voice-twins";
import type { LlmTier } from "@/server/jarvis/types";
import {
  AdminListboxSelect,
  type AdminListboxOption,
} from "@/components/admin/admin-listbox-select";
import { formatNumberIN } from "@/lib/ist-format";
import { SystemResetModal } from "@/components/admin/system-reset-modal";

interface PreferencesDashboardProps {
  initialProviders: ProviderKeyStatus[];
  initialVoiceSettings: JarvisSettingsRecord;
  initialVoices: VoiceOption[];
  initialMurfMonthlyUsage?: MurfMonthlyUsageSummary;
}

type ProviderModelState = Record<string, { fast: string; reasoning: string }>;

const PARALLEL_AGENT_OPTIONS: AdminListboxOption[] = [1, 2, 3, 4].map((n) => ({
  value: String(n),
  label: `${n} ${n === 1 ? "agent" : "agents"} max`,
  hint: n === 4 ? "Default parallel fan-out" : undefined,
}));

const RAG_TOP_K_OPTIONS: AdminListboxOption[] = [2, 3, 4, 5, 6, 8].map((n) => ({
  value: String(n),
  label: `Top ${n} chunks`,
  hint: n === 4 ? "Balanced context budget" : undefined,
}));

function buildInitialModelState(
  providers: ProviderKeyStatus[],
  saved: ModelPreferences | null,
): ProviderModelState {
  const connected = providers.filter((p) => p.source !== "missing");
  const state: ProviderModelState = {};
  for (const p of connected) {
    const provider = p.provider as AiProvider;
    state[provider] = {
      fast: saved?.[provider]?.fast ?? getRouterDefaultModel(provider, "fast"),
      reasoning:
        saved?.[provider]?.reasoning ??
        getRouterDefaultModel(provider, "reasoning"),
    };
  }
  return state;
}

function voiceSelectValue(settings: JarvisSettingsRecord): string {
  if (settings.activeVoiceProvider === "edge") {
    return `edge:${settings.activeVoiceId || "en-US-ChristopherNeural"}`;
  }
  return `murf:${settings.activeVoiceId || "Gordon"}`;
}

function parseVoiceSelect(raw: string): {
  provider: VoiceProvider;
  voiceId: string | null;
} {
  if (raw.startsWith("edge:")) {
    return {
      provider: "edge",
      voiceId: raw.replace("edge:", "") || "en-US-ChristopherNeural",
    };
  }
  return {
    provider: "murf",
    voiceId: raw.replace("murf:", "") || null,
  };
}

export function PreferencesDashboard({
  initialProviders,
  initialVoiceSettings,
  initialVoices,
  initialMurfMonthlyUsage,
}: PreferencesDashboardProps) {
  const router = useRouter();
  const {
    assistantName: ctxAssistantName,
    setAssistantName: setGlobalAssistantName,
  } = useAssistantName();
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [providers] = useState(initialProviders);
  const [voiceSettings, setVoiceSettings] =
    useState<JarvisSettingsRecord>(initialVoiceSettings);
  const displayAssistantName = resolveAssistantName(
    voiceSettings.assistantName ?? ctxAssistantName,
  );
  const [voices] = useState<VoiceOption[]>(initialVoices);
  const [resetModalOpen, setResetModalOpen] = useState(false);
  const [murfUsage, setMurfUsage] = useState<MurfMonthlyUsageSummary>(() => {
    if (initialMurfMonthlyUsage) return initialMurfMonthlyUsage;
    const snap = computeMurfQuotaSnapshot(
      0,
      initialVoiceSettings.murfMonthlyCharCap,
    );
    return {
      usedChars: snap.usedChars,
      monthlyCap: snap.monthlyCap,
      percentUsed: snap.percentUsed,
      warningLevel: snap.warningLevel,
    };
  });
  const [modelState, setModelState] = useState<ProviderModelState>(() =>
    buildInitialModelState(
      initialProviders,
      initialVoiceSettings.modelPreferences,
    ),
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeLoading, setActiveLoading] = useState<string | null>(null);
  const [assistantNameInput, setAssistantNameInput] = useState<string>(() =>
    resolveAssistantName(initialVoiceSettings.assistantName),
  );
  const [assistantNameError, setAssistantNameError] = useState<string | null>(
    null,
  );
  const [preferredAddressInput, setPreferredAddressInput] = useState<string>(
    initialVoiceSettings.preferredAddress ?? "",
  );
  const [isPending, startTransition] = useTransition();

  const connectedProviders = useMemo(
    () => providers.filter((p) => p.source !== "missing"),
    [providers],
  );

  const voiceOptions = useMemo<AdminListboxOption[]>(
    () =>
      voices.map((v) => ({
        value: `${v.provider}:${v.id}`,
        label: v.name,
        hint:
          v.description ??
          (v.provider === "murf"
            ? "Falcon 2.1 neural voice"
            : "Keyless fallback"),
        group: v.provider === "murf" ? "Murf Falcon 2.1" : "Edge-TTS",
      })),
    [voices],
  );

  const edgeTwinOptions = useMemo<AdminListboxOption[]>(
    () =>
      CURATED_EDGE_TWIN_VOICES.map((v) => ({
        value: v.id,
        label: v.name,
        hint: v.pairedWith
          ? `Twin for ${v.pairedWith}`
          : "Alternate Edge voice",
      })),
    [],
  );

  const displayedQuota = useMemo(() => {
    const snap = computeMurfQuotaSnapshot(
      murfUsage.usedChars,
      voiceSettings.murfMonthlyCharCap,
    );
    return snap;
  }, [murfUsage.usedChars, voiceSettings.murfMonthlyCharCap]);

  const handleAssistantNameSave = (overrideValue?: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setAssistantNameError(null);

    const raw =
      overrideValue !== undefined ? overrideValue : assistantNameInput;
    const validation = validateAssistantNameInput(raw);
    if (!validation.ok) {
      setAssistantNameError(validation.error);
      return;
    }

    const cleanName = validation.value;
    setAssistantNameInput(cleanName);
    setActiveLoading("assistantName");

    startTransition(async () => {
      const res = await updateJarvisAssistantNameAction({
        assistantName: cleanName,
      });
      setActiveLoading(null);

      if (res.success && res.voiceSettings) {
        const savedName = resolveAssistantName(res.voiceSettings.assistantName);
        setVoiceSettings(res.voiceSettings);
        setAssistantNameInput(savedName);
        setGlobalAssistantName(savedName);
        setStatusMessage(
          `Saved assistant display name: "${savedName}". Cache invalidated.`,
        );
        router.refresh();
      } else {
        const msg = res.error || "Failed to save assistant display name.";
        setAssistantNameError(msg);
        setErrorMessage(msg);
      }
    });
  };

  const handlePreferredAddressSave = (overrideValue?: string | null) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setActiveLoading("salutation");

    const raw =
      overrideValue !== undefined ? overrideValue : preferredAddressInput;
    const clean = raw?.trim() || null;

    startTransition(async () => {
      const res = await updateJarvisPreferredAddressAction({
        preferredAddress: clean,
      });
      setActiveLoading(null);

      if (res.success && res.voiceSettings) {
        setVoiceSettings(res.voiceSettings);
        setPreferredAddressInput(res.voiceSettings.preferredAddress ?? "");
        setStatusMessage(
          res.voiceSettings.preferredAddress
            ? `Saved preferred salutation: "${res.voiceSettings.preferredAddress}".`
            : 'Reset salutation to default ("Divyesh").',
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to save preferred salutation.");
      }
    });
  };

  const handleVoiceSave = () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setActiveLoading("voice");

    startTransition(async () => {
      const res = await updateJarvisVoiceSettingsAction({
        activeVoiceProvider: voiceSettings.activeVoiceProvider,
        activeVoiceId: voiceSettings.activeVoiceId,
        voiceCallAutoSend: voiceSettings.voiceCallAutoSend,
        murfMonthlyCharCap: voiceSettings.murfMonthlyCharCap,
        reserveMurfForLiveCall: voiceSettings.reserveMurfForLiveCall,
        pairedEdgeVoiceId: voiceSettings.pairedEdgeVoiceId,
      });
      setActiveLoading(null);

      if (res.success && res.voiceSettings) {
        setVoiceSettings(res.voiceSettings);
        if (res.murfMonthlyUsage) {
          setMurfUsage(res.murfMonthlyUsage);
        }
        setStatusMessage(
          "Saved voice, Murf quota limit, and Edge twin settings.",
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to save voice settings.");
      }
    });
  };

  const handleOrchestrationSave = (modeOverride?: OrchestrationMode) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setActiveLoading("orchestration");

    const mode = modeOverride ?? voiceSettings.orchestrationMode;
    startTransition(async () => {
      const res = await updateJarvisOrchestrationSettingsAction({
        orchestrationMode: mode,
        maxParallelAgents: voiceSettings.maxParallelAgents,
        ragTopK: voiceSettings.ragTopK,
      });
      setActiveLoading(null);

      if (res.success && res.voiceSettings) {
        setVoiceSettings(res.voiceSettings);
        setStatusMessage(
          res.voiceSettings.orchestrationMode === "auto"
            ? "Saved Auto (LangGraph multi-agent) orchestration settings."
            : "Saved Manual single-loop orchestration mode.",
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to save orchestration settings.");
      }
    });
  };

  const handleModelSave = () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setActiveLoading("models");

    const payload: ModelPreferences = {};
    for (const [provider, tiers] of Object.entries(modelState)) {
      payload[provider as AiProvider] = {
        fast: tiers.fast,
        reasoning: tiers.reasoning,
      };
    }

    startTransition(async () => {
      const res = await updateJarvisModelPreferencesAction(payload);
      setActiveLoading(null);

      if (res.success && res.voiceSettings) {
        setVoiceSettings(res.voiceSettings);
        setStatusMessage(
          "Saved LLM model preferences for connected providers.",
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to save model preferences.");
      }
    });
  };

  const handlePreview = () => {
    setErrorMessage(null);
    setActiveLoading("voice_preview");

    const { provider, voiceId } =
      voiceSettings.activeVoiceProvider === "edge"
        ? {
            provider: "edge" as const,
            voiceId: voiceSettings.activeVoiceId || "en-US-ChristopherNeural",
          }
        : {
            provider: "murf" as const,
            voiceId: voiceSettings.activeVoiceId,
          };

    startTransition(async () => {
      try {
        const res = await fetch("/api/admin/voice/preview", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            activeVoiceProvider: provider,
            activeVoiceId: voiceId,
          }),
        });

        if (!res.ok) {
          const body = (await res.json().catch(() => null)) as {
            error?: string;
          } | null;
          throw new Error(body?.error || "Voice preview failed.");
        }

        const blob = await res.blob();
        const url = URL.createObjectURL(blob);
        if (previewAudioRef.current) {
          previewAudioRef.current.pause();
          previewAudioRef.current.src = url;
          await previewAudioRef.current.play();
        }
        setStatusMessage("Playing voice preview.");
      } catch (err: unknown) {
        setErrorMessage(
          err instanceof Error ? err.message : "Voice preview failed.",
        );
      } finally {
        setActiveLoading(null);
      }
    });
  };

  const setTierModel = (
    provider: AiProvider,
    tier: LlmTier,
    modelId: string,
  ) => {
    setModelState((prev) => ({
      ...prev,
      [provider]: {
        ...prev[provider]!,
        [tier]: modelId,
      },
    }));
  };

  return (
    <div className="space-y-8">
      <audio ref={previewAudioRef} className="sr-only" />

      {statusMessage && (
        <div
          role="status"
          className="flex items-center gap-2 rounded-lg border border-line-strong bg-ink/10 p-3 font-mono text-xs text-ink"
        >
          <Check className="size-4 shrink-0" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-red/40 bg-red/10 p-3 font-mono text-xs text-red"
        >
          {errorMessage}
        </div>
      )}

      <BrowserPolicyCard />

      {/* Assistant Display Name Section */}
      <section
        aria-labelledby="assistant-name-prefs-heading"
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="assistant-name-prefs-heading"
              className="font-display text-lg font-bold tracking-wider text-ink uppercase"
            >
              Assistant Display Name
            </h2>
            <p className="font-mono text-xs text-mute">
              Customize how your AI assistant introduces itself across prompts,
              Command Deck headers, Voice Live Call, and Telegram cards.
            </p>
          </div>
          <Badge
            data-testid="active-assistant-name-badge"
            className="gap-1 border-line-strong bg-ink/10 font-mono text-xs text-ink"
          >
            <Sparkles className="size-3" aria-hidden="true" />
            {displayAssistantName}
          </Badge>
        </div>

        <Card className="border-line p-5">
          <form
            aria-labelledby="assistant-name-prefs-heading"
            onSubmit={(e) => {
              e.preventDefault();
              handleAssistantNameSave();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="prefs-assistant-name"
                className="block font-mono text-2xs tracking-wider text-mute uppercase"
              >
                Assistant Display Name
              </label>
              <p
                id="prefs-assistant-name-hint"
                className="font-mono text-2xs text-mute"
              >
                1–24 characters (control chars &amp; HTML stripped). Default:{" "}
                {DEFAULT_ASSISTANT_NAME}.
              </p>
              <div className="flex flex-wrap gap-1.5 pt-0.5">
                {ASSISTANT_NAME_PRESETS.map((preset) => (
                  <button
                    key={preset}
                    type="button"
                    disabled={activeLoading === "assistantName" && isPending}
                    onClick={() => setAssistantNameInput(preset)}
                    className={`cursor-pointer rounded-sm border px-2.5 py-1 font-mono text-3xs uppercase transition ${
                      assistantNameInput.trim().toUpperCase() === preset
                        ? "border-ink bg-ink/10 text-ink"
                        : "border-line bg-surface text-mute hover:border-line-strong hover:text-ink"
                    }`}
                  >
                    {preset}
                  </button>
                ))}
              </div>
              <input
                id="prefs-assistant-name"
                name="assistantName"
                type="text"
                maxLength={ASSISTANT_NAME_MAX_LENGTH}
                enterKeyHint="done"
                aria-describedby="prefs-assistant-name-hint"
                aria-invalid={assistantNameError ? true : undefined}
                placeholder={DEFAULT_ASSISTANT_NAME}
                value={assistantNameInput}
                onChange={(e) => {
                  const clean = stripAssistantNameControlAndHtml(
                    e.target.value,
                  ).slice(0, ASSISTANT_NAME_MAX_LENGTH);
                  setAssistantNameInput(clean);
                  if (assistantNameError) setAssistantNameError(null);
                }}
                onBlur={() => {
                  const validation = validateAssistantNameInput(
                    stripAssistantNameUnsafeChars(assistantNameInput),
                  );
                  if (!validation.ok) {
                    setAssistantNameError(validation.error);
                  } else {
                    setAssistantNameInput(validation.value);
                  }
                }}
                className="min-h-11 w-full rounded-lg border border-line bg-surface/60 px-3 font-mono text-sm text-ink focus:border-ink focus:outline-hidden"
              />
              {assistantNameError ? (
                <p role="alert" className="font-mono text-xs text-red">
                  {assistantNameError}
                </p>
              ) : null}
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-1">
              {displayAssistantName !== DEFAULT_ASSISTANT_NAME && (
                <Button
                  type="button"
                  size="sm"
                  disabled={activeLoading === "assistantName" && isPending}
                  onClick={() =>
                    handleAssistantNameSave(DEFAULT_ASSISTANT_NAME)
                  }
                  className="min-h-11 border border-line bg-surface font-mono text-xs text-ink hover:bg-line/30"
                >
                  Reset to {DEFAULT_ASSISTANT_NAME}
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                data-testid="save-assistant-name-btn"
                disabled={activeLoading === "assistantName" && isPending}
                className="min-h-11 bg-cd-btn-bg px-4 font-mono text-xs font-bold text-bg hover:bg-white"
              >
                {activeLoading === "assistantName" && isPending ? (
                  <RefreshCw
                    className="size-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : null}
                Save display name
              </Button>
            </div>
          </form>
        </Card>
      </section>

      {/* User Salutation Section */}
      <section aria-labelledby="salutation-prefs-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="salutation-prefs-heading"
              className="font-display text-lg font-bold tracking-wider text-ink uppercase"
            >
              User Salutation
            </h2>
            <p className="font-mono text-xs text-mute">
              How {displayAssistantName} addresses you in Web Chat, Telegram
              briefings, and Live Voice Calls. Also updates automatically if you
              say &ldquo;Call me Boss&rdquo; in chat.
            </p>
          </div>
          <Badge className="gap-1 border-line-strong bg-ink/10 font-mono text-xs text-ink">
            <UserCheck className="size-3" aria-hidden="true" />
            {voiceSettings.preferredAddress || "Default · Divyesh"}
          </Badge>
        </div>

        <Card className="border-line p-5">
          <form
            aria-labelledby="salutation-prefs-heading"
            onSubmit={(e) => {
              e.preventDefault();
              handlePreferredAddressSave();
            }}
            className="space-y-4"
          >
            <div className="space-y-1.5">
              <label
                htmlFor="prefs-preferred-address"
                className="block font-mono text-2xs tracking-wider text-mute uppercase"
              >
                Preferred name or title
              </label>
              <p
                id="prefs-preferred-address-hint"
                className="font-mono text-2xs text-mute"
              >
                Leave blank to default to Divyesh. Maximum 40 characters (e.g.,
                Boss, Sir, Divyesh).
              </p>
              <input
                id="prefs-preferred-address"
                name="preferredAddress"
                type="text"
                maxLength={40}
                enterKeyHint="done"
                autoComplete="nickname"
                aria-describedby="prefs-preferred-address-hint"
                placeholder="Boss, Sir, or leave empty for Divyesh"
                value={preferredAddressInput}
                onChange={(e) => setPreferredAddressInput(e.target.value)}
                className="min-h-11 w-full rounded-lg border border-line bg-surface/60 px-3 font-mono text-sm text-ink focus:border-ink focus:outline-hidden"
              />
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-line pt-1">
              {voiceSettings.preferredAddress && (
                <Button
                  type="button"
                  size="sm"
                  disabled={activeLoading === "salutation" && isPending}
                  onClick={() => handlePreferredAddressSave(null)}
                  className="min-h-11 border border-line bg-surface font-mono text-xs text-ink hover:bg-line/30"
                >
                  Reset to default
                </Button>
              )}
              <Button
                type="submit"
                size="sm"
                data-testid="save-salutation-btn"
                disabled={activeLoading === "salutation" && isPending}
                className="min-h-11 bg-cd-btn-bg px-4 font-mono text-xs font-bold text-bg hover:bg-white"
              >
                {activeLoading === "salutation" && isPending ? (
                  <RefreshCw
                    className="size-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : null}
                Save salutation
              </Button>
            </div>
          </form>
        </Card>
      </section>

      {/* Voice + Murf Monthly Quota Section */}
      <section aria-labelledby="voice-prefs-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="voice-prefs-heading"
              className="font-display text-lg font-bold tracking-wider text-ink uppercase"
            >
              Voice &amp; Murf Quota
            </h2>
            <p className="font-mono text-xs text-mute">
              Live call and Telegram TTS. Auto-switches to your paired Edge
              neural twin at 95% monthly Murf quota or cooldown.
            </p>
          </div>
          <div className="flex items-center gap-2">
            {displayedQuota.warningLevel !== "ok" && (
              <Badge
                data-testid="murf-quota-warning"
                className={
                  displayedQuota.warningLevel === "critical"
                    ? "border-red/40 bg-red/10 font-mono text-xs text-red"
                    : "border-cd-line-strong bg-cd-surface-2 font-mono text-xs text-cd-text"
                }
              >
                {displayedQuota.warningLevel === "critical"
                  ? "95%+ Edge failover active"
                  : "80%+ Murf quota used"}
              </Badge>
            )}
            <Badge className="gap-1 border-arc/40 bg-arc/10 font-mono text-xs text-arc">
              <Mic className="size-3" aria-hidden="true" />
              {voiceSettings.activeVoiceProvider === "murf"
                ? "Murf Falcon 2.1"
                : "Edge-TTS"}
            </Badge>
          </div>
        </div>

        <Card className="space-y-5 border-line p-5">
          {/* Murf monthly usage progress meter */}
          <div className="space-y-2 rounded-lg border border-line/70 bg-surface/40 p-3.5">
            <div className="flex flex-wrap items-center justify-between gap-2 font-mono text-xs">
              <span className="text-ink-soft">Monthly Murf usage (IST)</span>
              <span
                className={`font-bold tabular-nums ${
                  displayedQuota.warningLevel === "critical"
                    ? "text-red"
                    : displayedQuota.warningLevel === "amber"
                      ? "text-ink"
                      : "text-arc"
                }`}
              >
                {formatNumberIN(displayedQuota.usedChars)} /{" "}
                {formatNumberIN(displayedQuota.monthlyCap)} chars (
                {displayedQuota.percentUsed}%)
              </span>
            </div>
            <progress
              className="jarvis-progress h-2 w-full"
              value={displayedQuota.percentUsed}
              max={100}
            />
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-2">
              <p
                id="prefs-voice-label"
                className="font-mono text-2xs tracking-wider text-mute uppercase"
              >
                Active voice
              </p>
              <AdminListboxSelect
                id="prefs-voice-select"
                label="Active voice"
                value={voiceSelectValue(voiceSettings)}
                options={voiceOptions}
                leadingIcon={<Mic className="size-4" aria-hidden="true" />}
                onChange={(raw) => {
                  const { provider, voiceId } = parseVoiceSelect(raw);
                  setVoiceSettings((prev) => ({
                    ...prev,
                    activeVoiceProvider: provider,
                    activeVoiceId: voiceId,
                    pairedEdgeVoiceId:
                      provider === "murf"
                        ? resolveEdgeTwinVoiceId(voiceId, null)
                        : prev.pairedEdgeVoiceId,
                  }));
                }}
              />
            </div>

            <div className="space-y-2">
              <p
                id="prefs-edge-twin-label"
                className="font-mono text-2xs tracking-wider text-mute uppercase"
              >
                Paired Edge-TTS fallback twin
              </p>
              <AdminListboxSelect
                id="prefs-edge-twin-select"
                label="Paired Edge-TTS twin"
                value={voiceSettings.pairedEdgeVoiceId}
                options={edgeTwinOptions}
                onChange={(pairedEdgeVoiceId) =>
                  setVoiceSettings((prev) => ({
                    ...prev,
                    pairedEdgeVoiceId,
                  }))
                }
              />
            </div>
          </div>

          <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
            <div className="space-y-1.5">
              <label
                htmlFor="prefs-murf-cap"
                className="block font-mono text-2xs tracking-wider text-mute uppercase"
              >
                Monthly Murf char cap
              </label>
              <input
                id="prefs-murf-cap"
                type="number"
                min={1000}
                max={10000000}
                step={5000}
                value={voiceSettings.murfMonthlyCharCap}
                onChange={(e) => {
                  const val = Number(e.target.value);
                  setVoiceSettings((prev) => ({
                    ...prev,
                    murfMonthlyCharCap: Number.isFinite(val)
                      ? Math.max(1000, Math.round(val))
                      : prev.murfMonthlyCharCap,
                  }));
                }}
                className="h-10 w-full rounded-lg border border-line bg-surface/60 px-3 font-mono text-xs text-ink focus:border-ink focus:outline-hidden"
              />
            </div>

            <div className="flex flex-col justify-end gap-2">
              <label
                htmlFor="prefs-voice-reserve-live"
                className="flex cursor-pointer items-center gap-3 rounded-lg border border-line/80 bg-surface/30 px-3 py-2.5 font-mono text-xs text-ink transition-colors hover:border-ink/40 hover:bg-surface/50"
              >
                <input
                  id="prefs-voice-reserve-live"
                  type="checkbox"
                  checked={voiceSettings.reserveMurfForLiveCall}
                  onChange={(e) =>
                    setVoiceSettings((prev) => ({
                      ...prev,
                      reserveMurfForLiveCall: e.target.checked,
                    }))
                  }
                  className="size-4 shrink-0 cursor-pointer rounded-sm border-line accent-ink"
                />
                Reserve Murf for Live Call only (Telegram &amp; briefings use
                Edge twin)
              </label>
            </div>
          </div>

          <label
            htmlFor="prefs-voice-autosend"
            className="flex cursor-pointer items-center gap-3 rounded-lg border border-line/80 bg-surface/30 px-3 py-2.5 font-mono text-xs text-ink transition-colors hover:border-ink/40 hover:bg-surface/50"
          >
            <input
              id="prefs-voice-autosend"
              type="checkbox"
              checked={voiceSettings.voiceCallAutoSend}
              onChange={(e) =>
                setVoiceSettings((prev) => ({
                  ...prev,
                  voiceCallAutoSend: e.target.checked,
                }))
              }
              className="size-4 shrink-0 cursor-pointer rounded-sm border-line accent-ink"
            />
            Auto-send on silence (live call)
          </label>

          <div className="flex flex-wrap gap-2 border-t border-line pt-1">
            <Button
              type="button"
              size="sm"
              disabled={activeLoading === "voice_preview" && isPending}
              onClick={handlePreview}
              className="h-10 gap-1 border border-line bg-surface font-mono text-xs text-ink hover:bg-line/30"
            >
              {activeLoading === "voice_preview" && isPending ? (
                <RefreshCw
                  className="size-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : (
                <Play className="size-3.5" aria-hidden="true" />
              )}
              Preview voice
            </Button>
            <Button
              type="button"
              size="sm"
              disabled={activeLoading === "voice" && isPending}
              onClick={handleVoiceSave}
              className="h-10 bg-cd-btn-bg px-4 font-mono text-xs font-bold text-bg hover:bg-white"
            >
              Save voice
            </Button>
          </div>
        </Card>
      </section>

      {/* Orchestration Mode (Auto LangGraph vs Manual) */}
      <section
        aria-labelledby="orchestration-prefs-heading"
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="orchestration-prefs-heading"
              className="font-display text-lg font-bold tracking-wider text-ink uppercase"
            >
              Orchestration Mode
            </h2>
            <p className="font-mono text-xs text-mute">
              Auto routes turns via LangGraph.js (Groq 20B planner + 6
              specialists + adaptive Hybrid RAG). Manual restores the legacy
              single-loop dropdown routing.
            </p>
          </div>
          <Badge className="gap-1 border-emerald/40 bg-emerald/10 font-mono text-xs text-emerald">
            <GitBranch className="size-3" aria-hidden="true" />
            {voiceSettings.orchestrationMode === "auto"
              ? "Auto · LangGraph"
              : "Manual · Legacy"}
          </Badge>
        </div>

        <Card className="space-y-5 border-line p-5">
          <div
            role="radiogroup"
            aria-label={`${displayAssistantName} orchestration mode`}
            className="grid grid-cols-1 gap-3 sm:grid-cols-2"
          >
            {(
              [
                {
                  mode: "auto" as const,
                  title: "Auto (LangGraph v4)",
                  detail:
                    "0ms pre-router · Groq 20B fan-out · Gemini 4 thinking · Hybrid RAG",
                },
                {
                  mode: "manual" as const,
                  title: "Manual (Legacy Cascade)",
                  detail:
                    "Word-count fast/reasoning split using per-provider dropdown overrides",
                },
              ] as const
            ).map((opt) => {
              const selected = voiceSettings.orchestrationMode === opt.mode;
              return (
                <button
                  key={opt.mode}
                  type="button"
                  role="radio"
                  aria-checked={selected}
                  data-testid={`orchestration-mode-${opt.mode}`}
                  onClick={() =>
                    setVoiceSettings((prev) => ({
                      ...prev,
                      orchestrationMode: opt.mode,
                    }))
                  }
                  className={`rounded-lg border p-3.5 text-left transition-colors ${
                    selected
                      ? "border-line-strong bg-ink/10 text-ink"
                      : "border-line bg-surface/40 text-ink-soft hover:border-line hover:bg-surface/60"
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="font-mono text-xs font-bold tracking-wider uppercase">
                      {opt.title}
                    </span>
                    {selected && (
                      <Check
                        className="size-3.5 shrink-0 text-ink"
                        aria-hidden="true"
                      />
                    )}
                  </div>
                  <p className="mt-1 font-mono text-2xs text-mute">
                    {opt.detail}
                  </p>
                </button>
              );
            })}
          </div>

          {voiceSettings.orchestrationMode === "auto" && (
            <div
              data-testid="auto-orchestration-controls"
              className="grid grid-cols-1 gap-4 border-t border-line/70 pt-2 sm:grid-cols-2"
            >
              <div className="space-y-1.5">
                <p className="font-mono text-2xs tracking-wider text-mute uppercase">
                  Max parallel agents
                </p>
                <AdminListboxSelect
                  id="prefs-max-parallel-agents"
                  label="Max parallel agents"
                  variant="compact"
                  value={String(voiceSettings.maxParallelAgents)}
                  options={PARALLEL_AGENT_OPTIONS}
                  onChange={(raw) =>
                    setVoiceSettings((prev) => ({
                      ...prev,
                      maxParallelAgents: Math.max(
                        1,
                        Math.min(4, Number(raw) || 4),
                      ),
                    }))
                  }
                />
              </div>

              <div className="space-y-1.5">
                <p className="font-mono text-2xs tracking-wider text-mute uppercase">
                  Hybrid RAG top-K chunks
                </p>
                <AdminListboxSelect
                  id="prefs-rag-top-k"
                  label="Hybrid RAG top-K"
                  variant="compact"
                  value={String(voiceSettings.ragTopK)}
                  options={RAG_TOP_K_OPTIONS}
                  onChange={(raw) =>
                    setVoiceSettings((prev) => ({
                      ...prev,
                      ragTopK: Math.max(1, Math.min(10, Number(raw) || 4)),
                    }))
                  }
                />
              </div>
            </div>
          )}

          <div className="flex justify-end border-t border-line pt-1">
            <Button
              type="button"
              size="sm"
              data-testid="save-orchestration-btn"
              disabled={activeLoading === "orchestration" && isPending}
              onClick={() => handleOrchestrationSave()}
              className="h-10 gap-1 bg-emerald px-4 font-mono text-xs font-bold text-bg hover:bg-emerald/90"
            >
              {activeLoading === "orchestration" && isPending ? (
                <RefreshCw
                  className="size-3.5 animate-spin"
                  aria-hidden="true"
                />
              ) : null}
              Save orchestration
            </Button>
          </div>
        </Card>
      </section>

      {/* Manual Mode Per-Provider Dropdowns (shown when Manual mode is selected) */}
      {voiceSettings.orchestrationMode === "manual" ? (
        <section
          aria-labelledby="model-prefs-heading"
          data-testid="manual-model-dropdowns"
          className="space-y-4"
        >
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <h2
                id="model-prefs-heading"
                className="font-display text-lg font-bold tracking-wider text-ink uppercase"
              >
                Manual LLM Models
              </h2>
              <p className="font-mono text-xs text-mute">
                Per-provider fast and reasoning model ids when Orchestration is
                set to Manual.
              </p>
            </div>
            <Badge className="gap-1 border-line-strong bg-ink/10 font-mono text-xs text-ink">
              <Cpu className="size-3" aria-hidden="true" />
              {connectedProviders.length} connected
            </Badge>
          </div>

          {connectedProviders.length === 0 ? (
            <Card className="border-line p-5 font-mono text-xs text-mute">
              No AI providers are configured yet. Add API keys on{" "}
              <Link href="/admin/settings" className="text-ink underline">
                Keys → AI Keys
              </Link>{" "}
              to unlock model selection.
            </Card>
          ) : (
            <div className="space-y-4">
              {connectedProviders.map((item) => {
                const provider = item.provider as AiProvider;
                const picks = modelState[provider];
                const allowed =
                  ALLOWED_PROVIDER_MODELS[
                    provider as keyof typeof ALLOWED_PROVIDER_MODELS
                  ];
                if (!picks || !allowed) return null;

                return (
                  <Card key={provider} className="space-y-4 border-line p-5">
                    <div className="border-b border-line pb-3">
                      <h3 className="font-display text-base font-bold text-ink uppercase">
                        {item.name}
                      </h3>
                      <p className="font-mono text-xs text-mute">
                        {item.description}
                      </p>
                    </div>

                    <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                      {(["fast", "reasoning"] as const).map((tier) => (
                        <div key={tier} className="space-y-1.5">
                          <label
                            htmlFor={`model-${provider}-${tier}`}
                            className="block font-mono text-2xs tracking-wider text-mute uppercase"
                          >
                            {tier === "fast" ? "Fast tier" : "Reasoning tier"}
                          </label>
                          <AdminListboxSelect
                            id={`model-${provider}-${tier}`}
                            label={
                              tier === "fast"
                                ? `${item.name} fast model`
                                : `${item.name} reasoning model`
                            }
                            variant="compact"
                            value={picks[tier]}
                            options={allowed[tier].map((modelId) => ({
                              value: modelId,
                              label: modelId,
                            }))}
                            onChange={(modelId) =>
                              setTierModel(provider, tier, modelId)
                            }
                          />
                        </div>
                      ))}
                    </div>
                  </Card>
                );
              })}

              <div className="flex justify-end">
                <Button
                  type="button"
                  size="sm"
                  disabled={activeLoading === "models" && isPending}
                  onClick={handleModelSave}
                  className="h-10 gap-1 bg-arc px-4 font-mono text-xs font-bold text-bg hover:bg-arc/90"
                >
                  {activeLoading === "models" && isPending ? (
                    <RefreshCw
                      className="size-3.5 animate-spin"
                      aria-hidden="true"
                    />
                  ) : null}
                  Save models
                </Button>
              </div>
            </div>
          )}
        </section>
      ) : (
        <Card
          data-testid="auto-routing-profile-summary"
          className="flex flex-wrap items-center justify-between gap-3 border-line bg-surface/40 p-4"
        >
          <div className="space-y-0.5">
            <p className="font-mono text-xs font-bold text-ink">
              Auto model routing active
            </p>
            <p className="font-mono text-2xs text-mute">
              Gemini 4 (Hydrogen/Argon) handles Finance/Brain (high), Research
              (medium), Strategy (xhigh), and Voice (low) with Groq 20B/120B,
              Mistral, and OpenRouter fallbacks. Manual dropdowns unlock when
              Manual mode is selected above.
            </p>
          </div>
          <Badge className="border-arc/40 bg-arc/10 font-mono text-3xs text-arc">
            {connectedProviders.length} keys connected
          </Badge>
        </Card>
      )}

      <ApplyProfileCard />

      <section
        aria-labelledby="onboarding-calibration-heading"
        className="space-y-4"
      >
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="onboarding-calibration-heading"
              className="font-display text-lg font-bold tracking-wider text-ink uppercase"
            >
              AI Onboarding &amp; Calibration
            </h2>
            <p className="font-mono text-xs text-mute">
              Re-run the 3-step AI wizard to re-sync your resume, adaptive
              operating rules, 90-day goals, and schedule windows.
            </p>
          </div>
          <Badge className="gap-1 border-line-strong bg-ink/10 font-mono text-xs text-ink">
            <Sparkles className="size-3" aria-hidden="true" />
            v11.1 Wizard
          </Badge>
        </div>

        <Card className="flex flex-wrap items-center justify-between gap-4 border-line p-5">
          <div className="max-w-xl space-y-1">
            <p className="font-mono text-sm font-bold text-ink">
              Re-calibrate {displayAssistantName} persona &amp; dossier
            </p>
            <p className="font-mono text-2xs text-mute">
              Walk through resume extraction and adaptive Q&amp;A again, then
              recompile `jarvis-master-dossier.md`.
            </p>
          </div>
          <Link
            href="/admin/onboarding?rerun=1"
            data-testid="rerun-ai-onboarding-link"
            className="inline-flex min-h-10 items-center gap-2 rounded-sm border border-cd-btn-bg bg-cd-btn-bg px-4 py-2 font-mono text-xs font-bold tracking-wider text-cd-btn-ink uppercase transition hover:opacity-90"
          >
            <Sparkles className="size-3.5" aria-hidden="true" />
            Re-run AI Onboarding
          </Link>
        </Card>
      </section>

      <section
        aria-labelledby="danger-zone-heading"
        data-testid="preferences-danger-zone"
        className="space-y-3 border-t border-danger/20 pt-4"
      >
        <div>
          <h2
            id="danger-zone-heading"
            className="font-display text-lg font-bold tracking-wider text-danger uppercase"
          >
            Danger zone
          </h2>
          <p className="mt-1 font-mono text-xs text-mute">
            Selectively wipe {displayAssistantName} and Life OS data. API keys,
            settings, and public portfolio content are always preserved.
          </p>
        </div>
        <Card className="flex flex-wrap items-center justify-between gap-4 border border-danger/30 bg-danger/5 p-5">
          <div className="max-w-xl space-y-1">
            <p className="font-mono text-sm font-bold text-ink">
              Reset {displayAssistantName} data
            </p>
            <p className="font-mono text-2xs text-mute">
              Start training from scratch with checkboxes for chat, brain, Life
              OS, schedules, and more.
            </p>
          </div>
          <Button
            type="button"
            size="sm"
            data-testid="open-system-reset-modal"
            onClick={() => setResetModalOpen(true)}
            className="border border-danger/40 bg-danger/15 font-mono text-xs text-danger hover:bg-danger/25"
          >
            <Trash2 className="size-3.5" aria-hidden="true" />
            Reset {displayAssistantName} data
          </Button>
        </Card>
      </section>

      <SystemResetModal
        open={resetModalOpen}
        onClose={() => setResetModalOpen(false)}
      />
    </div>
  );
}
