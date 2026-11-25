/**
 * @file settings-dashboard.tsx
 * @description Client dashboard for /admin/settings. Manages AES-256-GCM encrypted
 *              AI provider keys (Groq, Gemini, Mistral, OpenRouter) and Telegram bot
 *              credentials (bot token, chat id, webhook secret).
 *
 * @responsibilities
 * - Render 4 AI provider key cards with source status (database, environment, missing).
 * - Render Telegram configuration block for bot token, chat id, and webhook secret.
 * - Display masked key previews (•••• •••• •••• lastFour) for keys/tokens/secrets and
 *   full decrypted numeric Chat ID for allowlist confirmation.
 * - Handle saving, replacing, and clearing secrets via Server Actions and ConfirmDialog.
 * - Surface Telegram webhook registration status (including localhost skip notices).
 *
 * @dependencies
 * - src/components/ui/card.tsx
 * - src/components/ui/badge.tsx
 * - src/components/ui/button.tsx
 * - src/components/ui/input.tsx
 * - src/components/ui/confirm-dialog.tsx
 * - src/server/actions/settings.actions.ts
 *
 * @usedBy
 * - src/app/admin/(dashboard)/settings/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import {
  Check,
  Clock,
  Globe,
  Key,
  Lock,
  MessageSquare,
  Mic,
  RefreshCw,
  Shield,
  Trash2,
} from "lucide-react";
import { ADMIN_KEYS_UPDATED_EVENT } from "@/components/admin/admin-shell";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import {
  clearIntegrationSecretAction,
  clearProviderSecretAction,
  clearTelegramSecretAction,
  registerTelegramWebhookAction,
  saveIntegrationSecretAction,
  saveProviderSecretAction,
  saveTelegramSecretAction,
  updateJarvisVoiceSettingsAction,
} from "@/server/actions/settings.actions";
import type {
  IntegrationSecretKind,
  IntegrationSettingsStatus,
  KeySource,
  ProviderKeyStatus,
  TelegramSecretKind,
  TelegramSettingsStatus,
  UpstashSecretKind,
  UpstashSettingsStatus,
} from "@/server/jarvis/provider-secret-service";
import {
  INTEGRATION_SECRET_KINDS,
  UPSTASH_SECRET_KINDS,
} from "@/server/validators/provider-secret.schema";
import type { QStashScheduleRegistrationResult } from "@/server/jarvis/qstash-schedule-service";
import type { WebhookRegistrationResult } from "@/server/jarvis/telegram-service";
import type { VoiceOption } from "@/server/jarvis/voice-service";
import type {
  JarvisSettingsRecord,
  VoiceProvider,
} from "@/server/jarvis/voice-settings-repository";

interface SettingsDashboardProps {
  initialProviders: ProviderKeyStatus[];
  initialTelegram: TelegramSettingsStatus;
  initialUpstash: UpstashSettingsStatus;
  initialIntegrations: IntegrationSettingsStatus;
  initialVoiceSettings: JarvisSettingsRecord;
  initialVoices: VoiceOption[];
}

function getSourceBadge(source: KeySource) {
  switch (source) {
    case "database":
      return (
        <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-[11px] gap-1">
          <Lock className="size-3" aria-hidden="true" /> Encrypted DB
        </Badge>
      );
    case "environment":
      return (
        <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-[11px] gap-1">
          <Shield className="size-3" aria-hidden="true" /> Environment Var
        </Badge>
      );
    default:
      return (
        <Badge className="border-red/40 bg-red/10 text-red font-mono text-[11px]">
          Missing
        </Badge>
      );
  }
}

export function SettingsDashboard({
  initialProviders,
  initialTelegram,
  initialUpstash,
  initialIntegrations,
  initialVoiceSettings,
  initialVoices,
}: SettingsDashboardProps) {
  const router = useRouter();
  const [providers, setProviders] =
    useState<ProviderKeyStatus[]>(initialProviders);
  const [telegram, setTelegram] =
    useState<TelegramSettingsStatus>(initialTelegram);
  const [upstash, setUpstash] = useState<UpstashSettingsStatus>(initialUpstash);
  const [integrations, setIntegrations] =
    useState<IntegrationSettingsStatus>(initialIntegrations);
  const [voiceSettings, setVoiceSettings] =
    useState<JarvisSettingsRecord>(initialVoiceSettings);
  const [voices, setVoices] = useState<VoiceOption[]>(initialVoices);

  const [inputKeys, setInputKeys] = useState<Record<string, string>>(() =>
    Object.fromEntries(initialProviders.map((p) => [p.provider, ""])),
  );
  const [integrationInputs, setIntegrationInputs] = useState<
    Record<IntegrationSecretKind, string>
  >({
    elevenlabs: "",
    firecrawl: "",
  });
  const [telegramInputs, setTelegramInputs] = useState<
    Record<TelegramSecretKind, string>
  >({
    telegram_bot: "",
    telegram_chat: "",
    telegram_webhook: "",
  });
  const [upstashInputs, setUpstashInputs] = useState<
    Record<UpstashSecretKind, string>
  >({
    upstash_redis_url: "",
    upstash_redis_token: "",
    qstash_url: "",
    qstash_token: "",
    qstash_current_signing_key: "",
    qstash_next_signing_key: "",
  });

  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [webhookStatus, setWebhookStatus] =
    useState<WebhookRegistrationResult | null>(null);
  const [qstashScheduleStatus, setQstashScheduleStatus] =
    useState<QStashScheduleRegistrationResult | null>(null);
  const [activeKeyLoading, setActiveKeyLoading] = useState<string | null>(null);
  const [isPending, startTransition] = useTransition();

  const configuredAiCount = providers.filter(
    (p) => p.source !== "missing",
  ).length;

  const focusField = (id: string) => {
    if (typeof document !== "undefined") {
      document.getElementById(id)?.focus();
    }
  };

  const handleInputChange = (provider: string, value: string) => {
    setInputKeys((prev) => ({ ...prev, [provider]: value }));
  };

  const handleTelegramInputChange = (
    kind: TelegramSecretKind,
    value: string,
  ) => {
    setTelegramInputs((prev) => ({ ...prev, [kind]: value }));
  };

  const handleUpstashInputChange = (kind: UpstashSecretKind, value: string) => {
    setUpstashInputs((prev) => ({ ...prev, [kind]: value }));
  };

  const handleIntegrationInputChange = (
    kind: IntegrationSecretKind,
    value: string,
  ) => {
    setIntegrationInputs((prev) => ({ ...prev, [kind]: value }));
  };

  const handleSaveIntegration = (
    kind: IntegrationSecretKind,
    label: string,
  ) => {
    const val = integrationInputs[kind]?.trim() || "";
    if (!val) {
      setErrorMessage(`Please enter an API key for ${label}.`);
      focusField(`integration-input-${kind}`);
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(kind);

    startTransition(async () => {
      const res = await saveIntegrationSecretAction(kind, val);
      setActiveKeyLoading(null);

      if (res.success) {
        if (res.integrations) setIntegrations(res.integrations);
        if (res.voices) setVoices(res.voices);
        if (res.voiceSettings) setVoiceSettings(res.voiceSettings);
        setIntegrationInputs((prev) => ({ ...prev, [kind]: "" }));
        setStatusMessage(
          `Successfully encrypted and saved ${label} API key in database.`,
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || `Failed to save ${label} API key.`);
      }
    });
  };

  const handleClearIntegration = (
    kind: IntegrationSecretKind,
    label: string,
  ) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(kind);

    startTransition(async () => {
      const res = await clearIntegrationSecretAction(kind);
      setActiveKeyLoading(null);

      if (res.success) {
        if (res.integrations) setIntegrations(res.integrations);
        if (res.voices) setVoices(res.voices);
        if (res.voiceSettings) setVoiceSettings(res.voiceSettings);
        setStatusMessage(
          `Removed database secret for ${label}. Runtime will fall back to environment variables if configured.`,
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || `Failed to clear ${label} API key.`);
      }
    });
  };

  const handleVoicePreferenceSave = (
    nextProvider: VoiceProvider,
    nextVoiceId: string | null,
    nextAutoSend: boolean,
  ) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setActiveKeyLoading("voice_preferences");

    startTransition(async () => {
      const res = await updateJarvisVoiceSettingsAction({
        activeVoiceProvider: nextProvider,
        elevenLabsVoiceId: nextVoiceId,
        voiceCallAutoSend: nextAutoSend,
      });
      setActiveKeyLoading(null);

      if (res.success && res.voiceSettings) {
        setVoiceSettings(res.voiceSettings);
        if (res.voices) setVoices(res.voices);
        setStatusMessage(
          `Saved active voice provider (${res.voiceSettings.activeVoiceProvider === "elevenlabs" ? "ElevenLabs Flash v2.5" : "Edge-TTS Christopher"}).`,
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to save voice settings.");
      }
    });
  };

  const notifyRailKeyCount = (nextProviders: ProviderKeyStatus[]) => {
    if (typeof window === "undefined") return;
    const configuredKeysCount = nextProviders.filter(
      (p) => p.source !== "missing",
    ).length;
    window.dispatchEvent(
      new CustomEvent(ADMIN_KEYS_UPDATED_EVENT, {
        detail: { configuredKeysCount },
      }),
    );
  };

  const handleSaveProvider = (provider: string, label: string) => {
    const key = inputKeys[provider]?.trim() || "";
    if (!key) {
      setErrorMessage(`Please enter an API key for ${label}.`);
      focusField(`ai-key-${provider}`);
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(provider);

    startTransition(async () => {
      const res = await saveProviderSecretAction(provider, key);
      setActiveKeyLoading(null);

      if (res.success && res.providers) {
        setProviders(res.providers);
        notifyRailKeyCount(res.providers);
        if (res.telegram) setTelegram(res.telegram);
        if (res.upstash) setUpstash(res.upstash);
        setInputKeys((prev) => ({ ...prev, [provider]: "" }));
        setStatusMessage(
          `Successfully encrypted and saved ${label} API key in database.`,
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to save provider key.");
      }
    });
  };

  const handleClearProvider = (provider: string, label: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(provider);

    startTransition(async () => {
      const res = await clearProviderSecretAction(provider);
      setActiveKeyLoading(null);

      if (res.success && res.providers) {
        setProviders(res.providers);
        notifyRailKeyCount(res.providers);
        if (res.telegram) setTelegram(res.telegram);
        if (res.upstash) setUpstash(res.upstash);
        setStatusMessage(
          `Removed database secret for ${label}. Runtime will fall back to environment variables if configured.`,
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to clear provider secret.");
      }
    });
  };

  const handleSaveTelegram = (kind: TelegramSecretKind, label: string) => {
    const val = telegramInputs[kind]?.trim() || "";
    if (!val) {
      setErrorMessage(`Please enter a value for Telegram ${label}.`);
      focusField(`telegram-input-${kind}`);
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(kind);

    startTransition(async () => {
      const res = await saveTelegramSecretAction(kind, val);
      setActiveKeyLoading(null);

      if (res.success && res.telegram) {
        setTelegram(res.telegram);
        if (res.providers) setProviders(res.providers);
        if (res.upstash) setUpstash(res.upstash);
        setTelegramInputs((prev) => ({ ...prev, [kind]: "" }));
        setWebhookStatus(res.webhookStatus ?? null);
        setStatusMessage(
          `Successfully encrypted and saved Telegram ${label} in database.`,
        );
      } else {
        setErrorMessage(res.error || `Failed to save Telegram ${label}.`);
        focusField(`telegram-input-${kind}`);
      }
    });
  };

  const handleRegisterTelegramWebhook = () => {
    setErrorMessage(null);
    setStatusMessage(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading("telegram_register_webhook");

    startTransition(async () => {
      const res = await registerTelegramWebhookAction();
      setActiveKeyLoading(null);

      if (res.success) {
        if (res.telegram) setTelegram(res.telegram);
        if (res.providers) setProviders(res.providers);
        if (res.upstash) setUpstash(res.upstash);
        setWebhookStatus(res.webhookStatus ?? null);
        if (res.webhookStatus?.registered) {
          setStatusMessage(res.webhookStatus.message);
        } else if (res.webhookStatus) {
          setErrorMessage(res.webhookStatus.message);
        }
        router.refresh();
      } else {
        setErrorMessage(res.error || "Failed to register Telegram webhook.");
      }
    });
  };

  const handleClearTelegram = (kind: TelegramSecretKind, label: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(kind);

    startTransition(async () => {
      const res = await clearTelegramSecretAction(kind);
      setActiveKeyLoading(null);

      if (res.success && res.telegram) {
        setTelegram(res.telegram);
        if (res.providers) setProviders(res.providers);
        if (res.upstash) setUpstash(res.upstash);
        setStatusMessage(
          `Removed database secret for Telegram ${label}. Legacy environment fallback applies if set.`,
        );
      } else {
        setErrorMessage(res.error || `Failed to clear Telegram ${label}.`);
      }
    });
  };

  const handleSaveUpstash = (kind: UpstashSecretKind, label: string) => {
    const val = upstashInputs[kind]?.trim() || "";
    if (!val) {
      setErrorMessage(`Please enter a value for ${label}.`);
      focusField(`upstash-input-${kind}`);
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(kind);

    startTransition(async () => {
      try {
        const response = await fetch("/api/admin/settings/upstash", {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind, value: val }),
        });
        const res = (await response.json()) as {
          success?: boolean;
          error?: string;
          upstash?: UpstashSettingsStatus;
          qstashScheduleStatus?: QStashScheduleRegistrationResult;
        };
        setActiveKeyLoading(null);

        if (response.ok && res.success) {
          if (res.upstash) setUpstash(res.upstash);
          setUpstashInputs((prev) => ({ ...prev, [kind]: "" }));
          setQstashScheduleStatus(res.qstashScheduleStatus ?? null);
          setStatusMessage(
            `Successfully encrypted and saved ${label} in database.`,
          );
        } else {
          setErrorMessage(res.error || `Failed to save ${label}.`);
          focusField(`upstash-input-${kind}`);
        }
      } catch {
        setActiveKeyLoading(null);
        setErrorMessage(
          `Network error while saving ${label}. Retry after a hard refresh.`,
        );
        focusField(`upstash-input-${kind}`);
      }
    });
  };

  const handleClearUpstash = (kind: UpstashSecretKind, label: string) => {
    setErrorMessage(null);
    setStatusMessage(null);
    setWebhookStatus(null);
    setQstashScheduleStatus(null);
    setActiveKeyLoading(kind);

    startTransition(async () => {
      try {
        const response = await fetch("/api/admin/settings/upstash", {
          method: "DELETE",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ kind }),
        });
        const res = (await response.json()) as {
          success?: boolean;
          error?: string;
          upstash?: UpstashSettingsStatus;
        };
        setActiveKeyLoading(null);

        if (response.ok && res.success && res.upstash) {
          setUpstash(res.upstash);
          setStatusMessage(
            `Removed database secret for ${label}. Runtime will fall back to environment variables if configured.`,
          );
        } else {
          setErrorMessage(res.error || `Failed to clear ${label}.`);
        }
      } catch {
        setActiveKeyLoading(null);
        setErrorMessage(`Network error while clearing ${label}.`);
      }
    });
  };

  const upstashPlaceholders: Record<UpstashSecretKind, string> = {
    upstash_redis_url: "https://xxxx.upstash.io",
    upstash_redis_token: "Paste Redis REST token...",
    qstash_url: "https://qstash-us-east-1.upstash.io",
    qstash_token: "Paste QStash token (registers 15-minute schedule)...",
    qstash_current_signing_key: "Paste current signing key...",
    qstash_next_signing_key: "Paste next signing key...",
  };

  const upstashHelp: Record<UpstashSecretKind, string> = {
    upstash_redis_url:
      "From Upstash Redis → REST API. HTTPS URL only. Database value overrides env.",
    upstash_redis_token:
      "Paired REST token for LLM rate-limit cooldowns across serverless isolates.",
    qstash_url:
      "Regional QStash REST host from the console Quickstart (EU or US). Pair with the token from the same region.",
    qstash_token:
      "From Upstash QStash console. Saving on a public HTTPS site creates the */15 cron for JARVIS.",
    qstash_current_signing_key:
      "Required to verify POST /api/cron/jarvis. Copy from QStash → Signing Keys.",
    qstash_next_signing_key:
      "Companion key for QStash rotation. Both signing keys must be set for production cron ticks.",
  };

  const telegramRows = [
    {
      kind: "telegram_bot" as const,
      meta: telegram.botToken,
      isSecret: true,
      placeholder: "Paste Telegram bot token from @BotFather...",
      helpText:
        "Saving replaces the stored bot token and refreshes the Telegram webhook when on a public HTTPS URL.",
      inputMode: "text" as const,
    },
    {
      kind: "telegram_chat" as const,
      meta: telegram.chatId,
      isSecret: false,
      placeholder: "Enter numeric chat ID (e.g. 987654321)...",
      helpText:
        "Numeric Telegram allowlist ID from @userinfobot. Encrypted at rest; shown in full so you can confirm access.",
      inputMode: "numeric" as const,
    },
    {
      kind: "telegram_webhook" as const,
      meta: telegram.webhookSecret,
      isSecret: true,
      placeholder: "Enter random webhook secret (A-Z, a-z, 0-9, _, -)...",
      helpText:
        "8-256 characters using only letters, numbers, underscores, or hyphens. Saving refreshes the webhook secret.",
      inputMode: "text" as const,
    },
  ];

  return (
    <div className="space-y-8">
      {/* Accessible Status & Error Feedback */}
      <div aria-live="polite" className="space-y-2">
        {statusMessage && (
          <div
            role="status"
            className="flex items-center gap-2 rounded-lg border border-gold/40 bg-gold/10 p-3 text-xs font-mono text-gold"
          >
            <Check className="size-4 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}
        {qstashScheduleStatus && (
          <div
            role="status"
            className={`rounded-lg border p-3 text-xs font-mono ${
              qstashScheduleStatus.registered
                ? "border-arc/40 bg-arc/10 text-arc"
                : qstashScheduleStatus.reason === "localhost" ||
                    qstashScheduleStatus.reason === "missing_token" ||
                    qstashScheduleStatus.reason === "missing_url"
                  ? "border-gold/40 bg-gold/10 text-gold"
                  : "border-red/40 bg-red/10 text-red"
            }`}
          >
            {qstashScheduleStatus.message}
          </div>
        )}
        {webhookStatus && (
          <div
            role="status"
            className={`rounded-lg border p-3 text-xs font-mono ${
              webhookStatus.registered
                ? "border-arc/40 bg-arc/10 text-arc"
                : webhookStatus.reason === "localhost" ||
                    webhookStatus.reason === "missing_pair"
                  ? "border-gold/40 bg-gold/10 text-gold"
                  : "border-red/40 bg-red/10 text-red"
            }`}
          >
            {webhookStatus.message}
          </div>
        )}
      </div>

      {errorMessage && (
        <div
          role="alert"
          aria-live="assertive"
          className="rounded-lg border border-red/40 bg-red/10 p-3 text-xs font-mono text-red"
        >
          {errorMessage}
        </div>
      )}

      {/* Security Architecture Banner */}
      <Card className="border-line p-4 bg-surface/40 space-y-2">
        <div className="flex items-center gap-2 text-gold">
          <Lock className="size-4" aria-hidden="true" />
          <h2 className="font-display text-sm font-bold uppercase tracking-wider">
            Zero-Exposure Key Architecture
          </h2>
        </div>
        <p className="text-xs text-mute font-mono leading-relaxed">
          Secrets are encrypted at rest with AES-256-GCM using a key derived
          from your server <code className="text-ink">AUTH_SECRET</code>.
          Ciphertext and masked credentials (AI keys, bot token, webhook secret)
          are never returned to the browser; only source status and the last
          four characters are shown. Your Telegram chat ID is shown in full
          after decryption so you can verify the allowlist. Database rows always
          take precedence over environment variables.
        </p>
      </Card>

      {/* Section 1: AI Provider Keys (4 providers) */}
      <section aria-labelledby="ai-providers-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="ai-providers-heading"
              className="font-display text-lg font-bold uppercase tracking-wider text-ink"
            >
              AI Provider Keys
            </h2>
            <p className="text-xs font-mono text-mute">
              Fast &amp; reasoning failover order: Groq · Gemini · Mistral ·
              OpenRouter
            </p>
          </div>
          <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-xs">
            {configuredAiCount} / 4 configured
          </Badge>
        </div>

        <div className="space-y-4">
          {providers.map((item) => {
            const isLoading = activeKeyLoading === item.provider && isPending;
            const isConfigured = item.source !== "missing";
            const currentInput = inputKeys[item.provider] || "";
            const inputId = `ai-key-${item.provider}`;
            const formHeadingId = `ai-heading-${item.provider}`;

            return (
              <Card
                key={item.provider}
                className="border-line p-5 space-y-4 hover:border-line/80 transition-colors"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-line pb-3">
                  <div className="flex items-center gap-3">
                    <div className="size-8 rounded-md border border-line bg-line/20 flex items-center justify-center text-ink shrink-0">
                      <Key className="size-4 text-gold" aria-hidden="true" />
                    </div>
                    <div>
                      <h3
                        id={formHeadingId}
                        className="font-display text-base font-bold uppercase text-ink"
                      >
                        {item.name}
                      </h3>
                      <p className="text-xs text-mute font-mono">
                        {item.description}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    {getSourceBadge(item.source)}
                    {item.updatedAt && (
                      <span className="text-[10px] font-mono text-mute hidden sm:inline">
                        Saved{" "}
                        {new Date(item.updatedAt).toLocaleDateString("en-IN")}
                      </span>
                    )}
                  </div>
                </div>

                {/* Status and Masked Preview */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-surface/30 p-3 rounded-md border border-line text-xs font-mono">
                  <span className="text-mute">Current Resolution:</span>
                  <span className="font-bold text-ink">
                    {isConfigured ? (
                      <span className="text-gold">
                        •••• •••• •••• {item.lastFour}
                      </span>
                    ) : (
                      <span className="text-red">Not configured</span>
                    )}
                  </span>
                </div>

                {/* Save / Replace Action Form */}
                <form
                  aria-labelledby={formHeadingId}
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveProvider(item.provider, item.name);
                  }}
                  className="space-y-2 pt-1"
                >
                  <label
                    htmlFor={inputId}
                    className="block text-[11px] font-mono uppercase tracking-wider text-mute"
                  >
                    {item.name} API Key
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      id={inputId}
                      name={`provider_${item.provider}`}
                      type="password"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={`Paste new ${item.name} API key...`}
                      value={currentInput}
                      onChange={(e) => {
                        handleInputChange(item.provider, e.target.value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      className="font-mono text-xs h-10 flex-1 border-line bg-bg text-ink"
                      disabled={isLoading}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isLoading}
                      className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 shrink-0 h-10 gap-1"
                    >
                      {isLoading ? (
                        <RefreshCw
                          className="size-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Lock className="size-3.5" aria-hidden="true" />
                      )}
                      {isConfigured ? "Replace Key" : "Save Key"}{" "}
                      <span className="sr-only">{item.name}</span>
                    </Button>

                    {item.source === "database" && (
                      <ConfirmDialog
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isLoading}
                            className="border border-line text-mute hover:text-red hover:border-red/40 text-xs font-mono h-10 gap-1"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            Clear DB Key{" "}
                            <span className="sr-only">{item.name}</span>
                          </Button>
                        }
                        title={`Clear ${item.name} DB Key?`}
                        description={`Remove the stored database secret for ${item.name}? Runtime will fall back to environment variables if configured.`}
                        onConfirm={() =>
                          handleClearProvider(item.provider, item.name)
                        }
                      />
                    )}
                  </div>
                </form>
              </Card>
            );
          })}
        </div>
      </section>

      {/* Section 2: Voice Synthesis & Web Search Keys */}
      <section aria-labelledby="voice-search-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="voice-search-heading"
              className="font-display text-lg font-bold uppercase tracking-wider text-ink"
            >
              Voice &amp; Web Search
            </h2>
            <p className="text-xs font-mono text-mute">
              ElevenLabs Flash v2.5 TTS (Edge fallback) and Firecrawl MCP
              search. Database secrets override env.
            </p>
          </div>
          <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-xs gap-1">
            <Mic className="size-3" aria-hidden="true" />{" "}
            {voiceSettings.activeVoiceProvider === "elevenlabs"
              ? "ElevenLabs"
              : "Edge-TTS"}
          </Badge>
        </div>

        <div className="space-y-4">
          {INTEGRATION_SECRET_KINDS.map((kind) => {
            const meta = integrations[kind];
            const isLoading = activeKeyLoading === kind && isPending;
            const isConfigured = meta.source !== "missing";
            const currentInput = integrationInputs[kind] || "";
            const inputId = `integration-input-${kind}`;
            const headingId = `integration-heading-${kind}`;
            const isElevenLabs = kind === "elevenlabs";

            return (
              <Card
                key={kind}
                className="border-line p-5 space-y-4 hover:border-line/80 transition-colors"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-line pb-3">
                  <div className="flex items-center gap-3">
                    <div className="size-8 rounded-md border border-line bg-line/20 flex items-center justify-center text-ink shrink-0">
                      {isElevenLabs ? (
                        <Mic className="size-4 text-gold" aria-hidden="true" />
                      ) : (
                        <Globe className="size-4 text-arc" aria-hidden="true" />
                      )}
                    </div>
                    <div>
                      <h3
                        id={headingId}
                        className="font-display text-base font-bold uppercase text-ink"
                      >
                        {meta.name}
                      </h3>
                      <p className="text-xs text-mute font-mono">
                        {meta.description}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    {getSourceBadge(meta.source)}
                    {meta.updatedAt && (
                      <span className="text-[10px] font-mono text-mute hidden sm:inline">
                        Saved{" "}
                        {new Date(meta.updatedAt).toLocaleDateString("en-IN")}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-surface/30 p-3 rounded-md border border-line text-xs font-mono">
                  <span className="text-mute">Current Resolution:</span>
                  <span className="font-bold text-ink">
                    {isConfigured ? (
                      <span className="text-gold">
                        •••• •••• •••• {meta.lastFour}
                      </span>
                    ) : (
                      <span className="text-mute">
                        {isElevenLabs
                          ? "Not configured (Edge-TTS active fallback)"
                          : "Not configured (keyless MCP mode)"}
                      </span>
                    )}
                  </span>
                </div>

                <form
                  aria-labelledby={headingId}
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveIntegration(kind, meta.name);
                  }}
                  className="space-y-2 pt-1"
                >
                  <label
                    htmlFor={inputId}
                    className="block text-[11px] font-mono uppercase tracking-wider text-mute"
                  >
                    {meta.name} API Key
                  </label>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      id={inputId}
                      name={`integration_${kind}`}
                      type="password"
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      placeholder={`Paste new ${meta.name} API key...`}
                      value={currentInput}
                      onChange={(e) => {
                        handleIntegrationInputChange(kind, e.target.value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      className="font-mono text-xs h-10 flex-1 border-line bg-bg text-ink"
                      disabled={isLoading}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isLoading}
                      className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 shrink-0 h-10 gap-1"
                    >
                      {isLoading ? (
                        <RefreshCw
                          className="size-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Lock className="size-3.5" aria-hidden="true" />
                      )}
                      {isConfigured ? "Replace Key" : "Save Key"}{" "}
                      <span className="sr-only">{meta.name}</span>
                    </Button>

                    {meta.source === "database" && (
                      <ConfirmDialog
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isLoading}
                            className="border border-line text-mute hover:text-red hover:border-red/40 text-xs font-mono h-10 gap-1"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            Clear DB Key{" "}
                            <span className="sr-only">{meta.name}</span>
                          </Button>
                        }
                        title={`Clear ${meta.name} DB Key?`}
                        description={`Remove the stored database secret for ${meta.name}? Runtime will fall back to environment variables if configured.`}
                        onConfirm={() =>
                          handleClearIntegration(kind, meta.name)
                        }
                      />
                    )}
                  </div>
                </form>

                {isElevenLabs && (
                  <div className="border-t border-line pt-4 space-y-3">
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <div className="space-y-1.5">
                        <label
                          htmlFor="jarvis-voice-select"
                          className="block text-[11px] font-mono uppercase tracking-wider text-mute"
                        >
                          Active Voice (Live Call &amp; Telegram)
                        </label>
                        <select
                          id="jarvis-voice-select"
                          name="activeVoice"
                          value={
                            voiceSettings.activeVoiceProvider === "edge"
                              ? "edge:en-US-ChristopherNeural"
                              : `elevenlabs:${voiceSettings.elevenLabsVoiceId || voices.find((v) => v.provider === "elevenlabs")?.id || "JBFqnCBsd6RMkjVDRZzb"}`
                          }
                          onChange={(e) => {
                            const raw = e.target.value;
                            if (raw.startsWith("edge:")) {
                              setVoiceSettings((prev) => ({
                                ...prev,
                                activeVoiceProvider: "edge",
                              }));
                            } else {
                              const id = raw.replace("elevenlabs:", "");
                              setVoiceSettings((prev) => ({
                                ...prev,
                                activeVoiceProvider: "elevenlabs",
                                elevenLabsVoiceId: id,
                              }));
                            }
                          }}
                          className="jarvis-select h-10 w-full rounded-md border border-line bg-bg px-3 text-xs font-mono text-ink focus-visible:outline-2 focus-visible:outline-gold"
                        >
                          {voices.map((v) => (
                            <option
                              key={`${v.provider}:${v.id}`}
                              value={`${v.provider}:${v.id}`}
                            >
                              {v.name} (
                              {v.provider === "elevenlabs"
                                ? "ElevenLabs"
                                : "Edge-TTS"}
                              )
                            </option>
                          ))}
                        </select>
                      </div>

                      <div className="flex items-end justify-between gap-3">
                        <label
                          htmlFor="voice-call-autosend"
                          className="flex items-center gap-2.5 text-xs font-mono text-ink cursor-pointer py-2"
                        >
                          <input
                            id="voice-call-autosend"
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
                          <span>Auto-send on silence (live call)</span>
                        </label>

                        <Button
                          type="button"
                          size="sm"
                          disabled={
                            activeKeyLoading === "voice_preferences" &&
                            isPending
                          }
                          onClick={() =>
                            handleVoicePreferenceSave(
                              voiceSettings.activeVoiceProvider,
                              voiceSettings.elevenLabsVoiceId,
                              voiceSettings.voiceCallAutoSend,
                            )
                          }
                          className="bg-arc text-bg font-mono text-xs font-bold hover:bg-arc/90 h-10 px-4 shrink-0"
                        >
                          Save Voice
                        </Button>
                      </div>
                    </div>
                  </div>
                )}
              </Card>
            );
          })}
        </div>
      </section>

      {/* Section 3: Upstash Redis & QStash */}
      <section aria-labelledby="upstash-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="upstash-heading"
              className="font-display text-lg font-bold uppercase tracking-wider text-ink"
            >
              Upstash Redis & QStash
            </h2>
            <p className="text-xs font-mono text-mute">
              Redis REST for LLM cooldowns. QStash replaces Vercel Hobby Cron
              with a 15-minute tick on /api/cron/jarvis. Values saved here
              override env.
            </p>
          </div>
          <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-xs gap-1">
            <Clock className="size-3" aria-hidden="true" /> Scheduling
          </Badge>
        </div>

        <div className="space-y-4">
          {UPSTASH_SECRET_KINDS.map((kind) => {
            const meta = upstash[kind];
            const isLoading = activeKeyLoading === kind && isPending;
            const isConfigured = meta.source !== "missing";
            const currentInput = upstashInputs[kind] || "";
            const inputId = `upstash-input-${kind}`;
            const helpId = `upstash-help-${kind}`;
            const headingId = `upstash-heading-${kind}`;
            const isUrlField =
              kind === "upstash_redis_url" || kind === "qstash_url";

            return (
              <Card
                key={kind}
                className="border-line p-5 space-y-4 hover:border-line/80 transition-colors"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-line pb-3">
                  <div className="flex items-center gap-3">
                    <div className="size-8 rounded-md border border-line bg-line/20 flex items-center justify-center text-ink shrink-0">
                      <Clock className="size-4 text-arc" aria-hidden="true" />
                    </div>
                    <div>
                      <h3
                        id={headingId}
                        className="font-display text-base font-bold uppercase text-ink"
                      >
                        {meta.name}
                      </h3>
                      <p className="text-xs text-mute font-mono">
                        {meta.description}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    {getSourceBadge(meta.source)}
                    {meta.updatedAt && (
                      <span className="text-[10px] font-mono text-mute hidden sm:inline">
                        Saved{" "}
                        {new Date(meta.updatedAt).toLocaleDateString("en-IN")}
                      </span>
                    )}
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-surface/30 p-3 rounded-md border border-line text-xs font-mono">
                  <span className="text-mute">Current Resolution:</span>
                  <span className="font-bold text-ink">
                    {isConfigured ? (
                      isUrlField ? (
                        <span className="text-gold">
                          HTTPS URL •••• {meta.lastFour}
                        </span>
                      ) : (
                        <span className="text-gold">
                          •••• •••• •••• {meta.lastFour}
                        </span>
                      )
                    ) : (
                      <span className="text-red">Not configured</span>
                    )}
                  </span>
                </div>

                <form
                  aria-labelledby={headingId}
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveUpstash(kind, meta.name);
                  }}
                  className="space-y-2 pt-1"
                >
                  <label
                    htmlFor={inputId}
                    className="block text-[11px] font-mono uppercase tracking-wider text-mute"
                  >
                    {meta.name}
                  </label>
                  <p id={helpId} className="text-[11px] font-mono text-mute/90">
                    {upstashHelp[kind]}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      id={inputId}
                      name={kind}
                      type={isUrlField ? "url" : "password"}
                      inputMode={isUrlField ? "url" : "text"}
                      autoComplete="off"
                      aria-describedby={helpId}
                      placeholder={upstashPlaceholders[kind]}
                      value={currentInput}
                      onChange={(e) => {
                        handleUpstashInputChange(kind, e.target.value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      className="font-mono text-xs h-10 flex-1 border-line bg-bg text-ink"
                      disabled={isLoading}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isLoading}
                      className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 shrink-0 h-10 gap-1"
                    >
                      {isLoading ? (
                        <RefreshCw
                          className="size-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Lock className="size-3.5" aria-hidden="true" />
                      )}
                      {isConfigured ? "Replace" : "Save"}{" "}
                      <span className="sr-only">{meta.name}</span>
                    </Button>

                    {meta.source === "database" && (
                      <ConfirmDialog
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isLoading}
                            className="border border-line text-mute hover:text-red hover:border-red/40 text-xs font-mono h-10 gap-1"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            Clear DB Key{" "}
                            <span className="sr-only">{meta.name}</span>
                          </Button>
                        }
                        title={`Clear ${meta.name}?`}
                        description={`Remove the stored database secret for ${meta.name}? Runtime will fall back to environment variables if configured.`}
                        onConfirm={() => handleClearUpstash(kind, meta.name)}
                      />
                    )}
                  </div>
                </form>
              </Card>
            );
          })}
        </div>
      </section>

      {/* Section 3: Telegram Bot Configuration (Keys-page-only) */}
      <section aria-labelledby="telegram-heading" className="space-y-4">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
          <div>
            <h2
              id="telegram-heading"
              className="font-display text-lg font-bold uppercase tracking-wider text-ink"
            >
              Telegram Bot Setup
            </h2>
            <p className="text-xs font-mono text-mute">
              Managed exclusively on this page. Saving Bot Token or Webhook
              Secret calls Telegram setWebhook on public HTTPS deployments.
            </p>
          </div>
          <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-xs gap-1">
            <MessageSquare className="size-3" aria-hidden="true" /> Admin-Only
            Config
          </Badge>
        </div>

        <div className="space-y-4">
          {telegramRows.map((row) => {
            const isLoading = activeKeyLoading === row.kind && isPending;
            const isConfigured = row.meta.source !== "missing";
            const currentInput = telegramInputs[row.kind] || "";
            const inputId = `telegram-input-${row.kind}`;
            const helpId = `telegram-help-${row.kind}`;
            const headingId = `telegram-heading-${row.kind}`;

            return (
              <Card
                key={row.kind}
                className="border-line p-5 space-y-4 hover:border-line/80 transition-colors"
              >
                <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-line pb-3">
                  <div className="flex items-center gap-3">
                    <div className="size-8 rounded-md border border-line bg-line/20 flex items-center justify-center text-ink shrink-0">
                      <MessageSquare
                        className="size-4 text-arc"
                        aria-hidden="true"
                      />
                    </div>
                    <div>
                      <h3
                        id={headingId}
                        className="font-display text-base font-bold uppercase text-ink"
                      >
                        {row.meta.name}
                      </h3>
                      <p className="text-xs text-mute font-mono">
                        {row.meta.description}
                      </p>
                    </div>
                  </div>

                  <div className="flex items-center gap-3">
                    {getSourceBadge(row.meta.source)}
                    {row.meta.updatedAt && (
                      <span className="text-[10px] font-mono text-mute hidden sm:inline">
                        Saved{" "}
                        {new Date(row.meta.updatedAt).toLocaleDateString(
                          "en-IN",
                        )}
                      </span>
                    )}
                  </div>
                </div>

                {/* Current Resolution Preview */}
                <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 bg-surface/30 p-3 rounded-md border border-line text-xs font-mono">
                  <span className="text-mute">Current Resolution:</span>
                  <span className="font-bold text-ink">
                    {isConfigured ? (
                      row.kind === "telegram_chat" ? (
                        <span
                          className="text-gold"
                          data-testid="telegram-chat-id-value"
                        >
                          {telegram.chatId.chatId}
                        </span>
                      ) : (
                        <span
                          className="text-gold"
                          data-testid={`telegram-masked-${row.kind}`}
                        >
                          •••• •••• •••• {row.meta.lastFour}
                        </span>
                      )
                    ) : (
                      <span className="text-red">Not configured</span>
                    )}
                  </span>
                </div>

                {/* Save / Replace Form */}
                <form
                  aria-labelledby={headingId}
                  onSubmit={(e) => {
                    e.preventDefault();
                    handleSaveTelegram(row.kind, row.meta.name);
                  }}
                  className="space-y-2 pt-1"
                >
                  <label
                    htmlFor={inputId}
                    className="block text-[11px] font-mono uppercase tracking-wider text-mute"
                  >
                    Telegram {row.meta.name}
                  </label>
                  <p id={helpId} className="text-[11px] font-mono text-mute/90">
                    {row.helpText}
                  </p>
                  <div className="flex flex-col sm:flex-row gap-2">
                    <Input
                      id={inputId}
                      name={row.kind}
                      type={row.isSecret ? "password" : "text"}
                      inputMode={row.inputMode}
                      autoComplete="off"
                      autoCorrect="off"
                      autoCapitalize="none"
                      spellCheck={false}
                      aria-describedby={helpId}
                      placeholder={row.placeholder}
                      value={currentInput}
                      onChange={(e) => {
                        handleTelegramInputChange(row.kind, e.target.value);
                        if (errorMessage) setErrorMessage(null);
                      }}
                      className="font-mono text-xs h-10 flex-1 border-line bg-bg text-ink"
                      disabled={isLoading}
                    />
                    <Button
                      type="submit"
                      size="sm"
                      disabled={isLoading}
                      className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 shrink-0 h-10 gap-1"
                    >
                      {isLoading ? (
                        <RefreshCw
                          className="size-3.5 animate-spin"
                          aria-hidden="true"
                        />
                      ) : (
                        <Lock className="size-3.5" aria-hidden="true" />
                      )}
                      {isConfigured ? "Replace" : "Save"}{" "}
                      <span className="sr-only">Telegram {row.meta.name}</span>
                    </Button>

                    {row.meta.source === "database" && (
                      <ConfirmDialog
                        trigger={
                          <Button
                            type="button"
                            size="sm"
                            variant="ghost"
                            disabled={isLoading}
                            className="border border-line text-mute hover:text-red hover:border-red/40 text-xs font-mono h-10 gap-1"
                          >
                            <Trash2 className="size-3.5" aria-hidden="true" />
                            Clear DB Key{" "}
                            <span className="sr-only">
                              Telegram {row.meta.name}
                            </span>
                          </Button>
                        }
                        title={`Clear Telegram ${row.meta.name}?`}
                        description={`Remove the encrypted database secret for Telegram ${row.meta.name}? Runtime will fall back to environment variables only if set.`}
                        onConfirm={() =>
                          handleClearTelegram(row.kind, row.meta.name)
                        }
                      />
                    )}
                  </div>
                </form>
              </Card>
            );
          })}

          <Card className="border-line p-5 space-y-4">
            <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
              <div>
                <h3 className="font-display text-base font-bold uppercase text-ink">
                  Register webhook
                </h3>
                <p className="text-xs font-mono text-mute">
                  Calls Telegram setWebhook with stored Bot Token and Webhook
                  Secret. Does not require re-pasting credentials.
                </p>
                {(() => {
                  const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
                  const target = appUrl
                    ? `${appUrl.replace(/\/+$/, "")}/api/telegram/webhook`
                    : null;
                  return target ? (
                    <p className="text-[10px] font-mono text-gold mt-2 break-all">
                      Target: {target}
                    </p>
                  ) : (
                    <p className="text-[10px] font-mono text-red mt-2">
                      Set NEXT_PUBLIC_APP_URL to your public HTTPS site URL.
                    </p>
                  );
                })()}
              </div>
              <Button
                type="button"
                size="sm"
                disabled={
                  (activeKeyLoading === "telegram_register_webhook" &&
                    isPending) ||
                  telegram.botToken.source === "missing" ||
                  telegram.webhookSecret.source === "missing"
                }
                onClick={handleRegisterTelegramWebhook}
                className="bg-arc text-bg font-mono text-xs font-bold hover:bg-arc/90 shrink-0 h-10 gap-1"
              >
                {activeKeyLoading === "telegram_register_webhook" &&
                isPending ? (
                  <RefreshCw
                    className="size-3.5 animate-spin"
                    aria-hidden="true"
                  />
                ) : (
                  <MessageSquare className="size-3.5" aria-hidden="true" />
                )}
                Register webhook
              </Button>
            </div>
          </Card>
        </div>
      </section>
    </div>
  );
}
