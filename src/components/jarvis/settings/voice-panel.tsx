import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Switch } from "@/components/ui/switch";
import { resolveAssistantName } from "@/lib/assistant-name";
import { SPEECH_LOCALE_OPTIONS } from "@/lib/speech-locale";
import { voiceClient } from "@/lib/voice-client";
import { type VoiceInfo } from "@/lib/voice-provider";
import { RefreshCw, Volume2 } from "lucide-react";
import {
  VOICE_PROVIDER_LABELS,
  apiVoiceProvider,
  voiceOptionKey,
} from "./settings-model";
import type { SettingsWorkspace } from "./use-settings-workspace";
export default function VoicePanel({
  formData,
  loadAll,
  voiceTesting,
  setVoiceTesting,
  setNotice,
  setFormData,
  voiceCatalog,
  voiceCatalogError,
  voiceHealth,
}: SettingsWorkspace) {
  return (
    <>
      <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
        <div className="mb-3 flex flex-wrap items-start justify-between gap-3">
          <div>
            <h2 className="font-mono text-3xs tracking-label text-cd-muted uppercase">
              Assistant &amp; Voice
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Pick how {formData.assistantName || "JARVIS"} sounds. Provider
              fallback and engine routing are automatic from your Vault API
              keys.
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="ghost"
              size="sm"
              onClick={() => void loadAll()}
            >
              <RefreshCw className="size-3.5" aria-hidden="true" />
              <span>Refresh</span>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={voiceTesting}
              onClick={async () => {
                setVoiceTesting(true);
                try {
                  const prov = apiVoiceProvider(formData.activeVoiceProvider);
                  const res = await voiceClient.synthesize({
                    text: `Hi, I am ${resolveAssistantName(formData.assistantName)}. Voice is online.`,
                    voiceId: formData.activeVoiceId || undefined,
                    provider:
                      formData.activeVoiceProvider === "auto"
                        ? undefined
                        : (prov as VoiceInfo["provider"]),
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
                    text: `Played via ${res.provider} (${res.latencyMs}ms).`,
                  });
                } catch (err) {
                  setNotice({
                    tone: "bad",
                    text:
                      err instanceof Error ? err.message : "Voice test failed.",
                  });
                } finally {
                  setVoiceTesting(false);
                }
              }}
            >
              <Volume2 className="size-3.5" aria-hidden="true" />
              <span>{voiceTesting ? "Testing…" : "Test Voice"}</span>
            </Button>
          </div>
        </div>

        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Assistant name
            </label>
            <input
              type="text"
              maxLength={24}
              value={formData.assistantName}
              onChange={(e) =>
                setFormData({ ...formData, assistantName: e.target.value })
              }
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 text-xs text-cd-text outline-none focus:border-cd-text"
              placeholder="JARVIS"
            />
          </div>
          <div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Voice
            </label>
            <select
              value={
                formData.activeVoiceId
                  ? voiceOptionKey(
                      formData.activeVoiceProvider,
                      formData.activeVoiceId,
                    )
                  : ""
              }
              onChange={(e) => {
                const raw = e.target.value;
                if (!raw) {
                  setFormData({
                    ...formData,
                    activeVoiceProvider: "auto",
                    activeVoiceId: "",
                  });
                  return;
                }
                const sep = raw.indexOf("::");
                const prov = raw.slice(0, sep);
                const voiceId = raw.slice(sep + 2);
                const storedProv = prov === "edge-tts" ? "edge" : prov;
                const providerVoices = {
                  ...(formData.voiceFallbackConfig.providerVoices ?? {}),
                  [prov]: voiceId,
                };
                setFormData({
                  ...formData,
                  activeVoiceProvider: storedProv,
                  activeVoiceId: voiceId,
                  pairedEdgeVoiceId:
                    prov === "edge-tts" ? voiceId : formData.pairedEdgeVoiceId,
                  voiceFallbackConfig: {
                    ...formData.voiceFallbackConfig,
                    providerVoices,
                  },
                });
              }}
              className="w-full rounded-lg border border-cd-line bg-cd-bg px-3 py-2 font-mono text-xs text-cd-text outline-none"
            >
              <option value="">Auto — best configured provider</option>
              {Object.entries(
                voiceCatalog
                  .filter(
                    (v) =>
                      v.gender?.toLowerCase() ===
                      (formData.voiceFallbackConfig.gender ?? "female"),
                  )
                  .reduce<Record<string, VoiceInfo[]>>((acc, v) => {
                    const key = v.provider || "edge-tts";
                    acc[key] = acc[key] ?? [];
                    acc[key].push(v);
                    return acc;
                  }, {}),
              )
                .sort(([a], [b]) => a.localeCompare(b))
                .map(([prov, voices]) => (
                  <optgroup
                    key={prov}
                    label={VOICE_PROVIDER_LABELS[prov] ?? prov}
                  >
                    {voices.map((v) => (
                      <option
                        key={`${prov}-${v.id}`}
                        value={voiceOptionKey(prov, v.id)}
                      >
                        {v.name}
                        {v.language ? ` · ${v.language}` : ""}
                        {v.gender ? ` · ${v.gender}` : ""}
                      </option>
                    ))}
                  </optgroup>
                ))}
            </select>
            {voiceCatalogError ? (
              <p className="mt-1 font-mono text-3xs text-cd-muted">
                {voiceCatalogError}
              </p>
            ) : null}
          </div>
          <div>
            <label className="mb-2 block text-xs">
              Spoken updates
              <select
                className="mt-1 block w-full rounded-lg border border-cd-line bg-cd-surface p-2"
                value={formData.voiceFallbackConfig.presence ?? "silent"}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    voiceFallbackConfig: {
                      ...formData.voiceFallbackConfig,
                      presence:
                        e.target.value === "companion"
                          ? "companion"
                          : e.target.value === "essential"
                            ? "essential"
                            : "silent",
                    },
                  })
                }
              >
                <option value="silent">Silent</option>
                <option value="essential">Essential · task results</option>
                <option value="companion">
                  Companion · results and greetings
                </option>
              </select>
            </label>
            <div className="mb-4 flex gap-2">
              {(["quietStart", "quietEnd"] as const).map((key) => (
                <label key={key} className="flex-1 text-xs">
                  {key === "quietStart" ? "Quiet from" : "Until"}
                  <select
                    className="mt-1 block w-full rounded-lg border border-cd-line bg-cd-surface p-2"
                    value={
                      formData.voiceFallbackConfig[key] ??
                      (key === "quietStart" ? 22 : 7)
                    }
                    onChange={(e) =>
                      setFormData({
                        ...formData,
                        voiceFallbackConfig: {
                          ...formData.voiceFallbackConfig,
                          [key]: Number(e.target.value),
                        },
                      })
                    }
                  >
                    {Array.from({ length: 24 }, (_, hour) => (
                      <option key={hour} value={hour}>
                        {String(hour).padStart(2, "0")}:00
                      </option>
                    ))}
                  </select>
                </label>
              ))}
            </div>
            <label className="mb-1 block font-mono text-3xs text-cd-muted uppercase">
              Voice gender
              <select
                className="mt-2 block w-full rounded-lg border border-cd-line bg-cd-surface p-2 text-sm text-cd-text"
                value={formData.voiceFallbackConfig.gender ?? "female"}
                onChange={(e) =>
                  setFormData({
                    ...formData,
                    activeVoiceId: "",
                    voiceFallbackConfig: {
                      ...formData.voiceFallbackConfig,
                      gender: e.target.value === "male" ? "male" : "female",
                    },
                  })
                }
              >
                <option value="female">Female</option>
                <option value="male">Male</option>
              </select>
            </label>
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
          <div className="flex items-center gap-3 md:pt-6">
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

        {voiceHealth?.providers ? (
          <div className="mt-4 grid grid-cols-2 gap-2 border-t border-cd-line pt-4 sm:grid-cols-3 lg:grid-cols-4">
            {Object.values(voiceHealth.providers).map((p) => (
              <div
                key={p.provider}
                className="rounded-lg border border-cd-line bg-cd-bg/60 px-3 py-2"
              >
                <div className="flex items-center justify-between gap-2">
                  <span className="truncate font-mono text-2xs font-medium text-cd-text">
                    {VOICE_PROVIDER_LABELS[p.provider] ?? p.provider}
                  </span>
                  <Badge
                    dot
                    tone={
                      p.healthy ? "ok" : p.configured ? "signal" : "default"
                    }
                  >
                    {p.healthy ? "ready" : p.configured ? "degraded" : "off"}
                  </Badge>
                </div>
                <p className="mt-1 truncate font-mono text-3xs text-cd-muted">
                  {p.provider === "edge-tts"
                    ? "No API key"
                    : p.secret_source && p.secret_source !== "none"
                      ? `Key: ${p.secret_source.toUpperCase()}`
                      : "Add key in Vault"}
                </p>
              </div>
            ))}
          </div>
        ) : null}
      </section>
    </>
  );
}
