"use client";

import { useMemo, useRef, useState, useTransition } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { Check, Cpu, Mic, Play, RefreshCw } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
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
  updateJarvisModelPreferencesAction,
  updateJarvisVoiceSettingsAction,
} from "@/server/actions/settings.actions";
import type {
  JarvisSettingsRecord,
  VoiceProvider,
} from "@/server/jarvis/voice-settings-repository";
import type { LlmTier } from "@/server/jarvis/types";

interface PreferencesDashboardProps {
  initialProviders: ProviderKeyStatus[];
  initialVoiceSettings: JarvisSettingsRecord;
  initialVoices: VoiceOption[];
}

type ProviderModelState = Record<string, { fast: string; reasoning: string }>;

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
}: PreferencesDashboardProps) {
  const router = useRouter();
  const previewAudioRef = useRef<HTMLAudioElement | null>(null);
  const [providers] = useState(initialProviders);
  const [voiceSettings, setVoiceSettings] =
    useState<JarvisSettingsRecord>(initialVoiceSettings);
  const [voices] = useState<VoiceOption[]>(initialVoices);
  const [modelState, setModelState] = useState<ProviderModelState>(() =>
    buildInitialModelState(
      initialProviders,
      initialVoiceSettings.modelPreferences,
    ),
  );
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeLoading, setActiveLoading] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const connectedProviders = useMemo(
    () => providers.filter((p) => p.source !== "missing"),
    [providers],
  );

  const handleVoiceSave = () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setActiveLoading("voice");

    startTransition(async () => {
      const res = await updateJarvisVoiceSettingsAction({
        activeVoiceProvider: voiceSettings.activeVoiceProvider,
        activeVoiceId: voiceSettings.activeVoiceId,
        voiceCallAutoSend: voiceSettings.voiceCallAutoSend,
      });
      setActiveLoading(null);

      if (res.success && res.voiceSettings) {
        setVoiceSettings(res.voiceSettings);
        setStatusMessage("Saved voice preferences for live call and Telegram.");
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to save voice settings.");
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
          className="flex items-center gap-2 rounded-lg border border-gold/40 bg-gold/10 p-3 text-xs font-mono text-gold"
        >
          <Check className="size-4 shrink-0" aria-hidden="true" />
          <span>{statusMessage}</span>
        </div>
      )}

      {errorMessage && (
        <div
          role="alert"
          className="rounded-lg border border-red/40 bg-red/10 p-3 text-xs font-mono text-red"
        >
          {errorMessage}
        </div>
      )}

      <section aria-labelledby="voice-prefs-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="voice-prefs-heading"
              className="font-display text-lg font-bold uppercase tracking-wider text-ink"
            >
              Voice
            </h2>
            <p className="text-xs font-mono text-mute">
              Live call and Telegram TTS. Murf Falcon 2.1 when configured; Edge
              Christopher as keyless fallback at runtime.
            </p>
          </div>
          <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-xs gap-1">
            <Mic className="size-3" aria-hidden="true" />
            {voiceSettings.activeVoiceProvider === "murf"
              ? "Murf Falcon 2.1"
              : "Edge-TTS"}
          </Badge>
        </div>

        <Card className="border-line p-5 space-y-4">
          <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
            <div className="space-y-1.5">
              <label
                htmlFor="prefs-voice-select"
                className="block text-[11px] font-mono uppercase tracking-wider text-mute"
              >
                Active Voice
              </label>
              <select
                id="prefs-voice-select"
                value={voiceSelectValue(voiceSettings)}
                onChange={(e) => {
                  const { provider, voiceId } = parseVoiceSelect(
                    e.target.value,
                  );
                  setVoiceSettings((prev) => ({
                    ...prev,
                    activeVoiceProvider: provider,
                    activeVoiceId: voiceId,
                  }));
                }}
                className="jarvis-select h-10 w-full rounded-md border border-line bg-bg px-3 text-xs font-mono text-ink focus-visible:outline-2 focus-visible:outline-gold"
              >
                {voices.map((v) => (
                  <option
                    key={`${v.provider}:${v.id}`}
                    value={`${v.provider}:${v.id}`}
                  >
                    {v.name} (
                    {v.provider === "murf" ? "Murf Falcon 2.1" : "Edge-TTS"})
                  </option>
                ))}
              </select>
            </div>

            <div className="flex flex-col justify-end gap-2">
              <label
                htmlFor="prefs-voice-autosend"
                className="flex items-center gap-2.5 text-xs font-mono text-ink cursor-pointer"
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
                  className="h-4 w-4 rounded border-line accent-gold cursor-pointer"
                />
                Auto-send on silence (live call)
              </label>
            </div>
          </div>

          <div className="flex flex-wrap gap-2 pt-2 border-t border-line">
            <Button
              type="button"
              size="sm"
              disabled={activeLoading === "voice_preview" && isPending}
              onClick={handlePreview}
              className="bg-surface border border-line text-ink font-mono text-xs h-10 gap-1 hover:bg-line/30"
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
              className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 h-10 px-4"
            >
              Save voice
            </Button>
          </div>
        </Card>
      </section>

      <section aria-labelledby="model-prefs-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="model-prefs-heading"
              className="font-display text-lg font-bold uppercase tracking-wider text-ink"
            >
              LLM Models
            </h2>
            <p className="text-xs font-mono text-mute">
              Per-provider fast and reasoning model ids for the JARVIS router.
              Failover order is unchanged; only the model id per slot is
              overridden.
            </p>
          </div>
          <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-xs gap-1">
            <Cpu className="size-3" aria-hidden="true" />
            {connectedProviders.length} connected
          </Badge>
        </div>

        {connectedProviders.length === 0 ? (
          <Card className="border-line p-5 text-xs font-mono text-mute">
            No AI providers are configured yet. Add API keys on{" "}
            <Link href="/admin/settings" className="text-gold underline">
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
                <Card key={provider} className="border-line p-5 space-y-4">
                  <div className="border-b border-line pb-3">
                    <h3 className="font-display text-base font-bold uppercase text-ink">
                      {item.name}
                    </h3>
                    <p className="text-xs text-mute font-mono">
                      {item.description}
                    </p>
                  </div>

                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    {(["fast", "reasoning"] as const).map((tier) => (
                      <div key={tier} className="space-y-1.5">
                        <label
                          htmlFor={`model-${provider}-${tier}`}
                          className="block text-[11px] font-mono uppercase tracking-wider text-mute"
                        >
                          {tier === "fast" ? "Fast tier" : "Reasoning tier"}
                        </label>
                        <select
                          id={`model-${provider}-${tier}`}
                          value={picks[tier]}
                          onChange={(e) =>
                            setTierModel(provider, tier, e.target.value)
                          }
                          className="jarvis-select h-10 w-full rounded-md border border-line bg-bg px-3 text-xs font-mono text-ink focus-visible:outline-2 focus-visible:outline-gold"
                        >
                          {allowed[tier].map((modelId) => (
                            <option key={modelId} value={modelId}>
                              {modelId}
                            </option>
                          ))}
                        </select>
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
                className="bg-arc text-bg font-mono text-xs font-bold hover:bg-arc/90 h-10 px-4 gap-1"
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
    </div>
  );
}
