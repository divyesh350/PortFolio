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

import { Suspense, useState, useTransition } from "react";
import { useRouter, useSearchParams } from "next/navigation";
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
import Link from "next/link";
import { AnchorCard } from "@/components/admin/settings/anchor-card";
import { BrowserlessCard } from "@/components/admin/settings/browserless-card";
import { KernelCard } from "@/components/admin/settings/kernel-card";
import { PlacesCard } from "@/components/admin/settings/places-card";
import {
  KeysSectionTabs,
  KeysTabPanel,
  parseKeysTab,
} from "@/components/admin/settings/keys-section-tabs";
import {
  B2StorageCard,
  type SerializedB2SettingsStatus,
} from "@/components/admin/settings/b2-storage-card";
import {
  InngestKeysCard,
  type SerializedInngestSettingsStatus,
} from "@/components/admin/settings/inngest-keys-card";
import { RunnerTokenCard } from "@/components/admin/settings/runner-token-card";
import { V11ProvidersCard } from "@/components/admin/settings/v11-providers-card";
import {
  GoogleWorkspaceCard,
  type SerializedGoogleWorkspaceStatus,
} from "@/components/admin/settings/google-workspace-card";
import { formatIstDate } from "@/lib/ist-format";

interface SettingsDashboardProps {
  initialProviders: ProviderKeyStatus[];
  initialTelegram: TelegramSettingsStatus;
  initialUpstash: UpstashSettingsStatus;
  initialIntegrations: IntegrationSettingsStatus;
  initialB2Status: SerializedB2SettingsStatus;
  initialInngest: SerializedInngestSettingsStatus;
  initialGoogleStatus: SerializedGoogleWorkspaceStatus;
}

function getSourceBadge(source: KeySource) {
  switch (source) {
    case "database":
      return (
        <Badge className="gap-1 border-line-strong bg-ink/10 font-mono text-2xs text-ink">
          <Lock className="size-3" aria-hidden="true" /> Encrypted DB
        </Badge>
      );
    case "environment":
      return (
        <Badge className="gap-1 border-arc/40 bg-arc/10 font-mono text-2xs text-arc">
          <Shield className="size-3" aria-hidden="true" /> Environment Var
        </Badge>
      );
    default:
      return (
        <Badge className="border-red/40 bg-red/10 font-mono text-2xs text-red">
          Missing
        </Badge>
      );
  }
}

function SettingsDashboardBody({
  initialProviders,
  initialTelegram,
  initialUpstash,
  initialIntegrations,
  initialB2Status,
  initialInngest,
  initialGoogleStatus,
}: SettingsDashboardProps) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const activeTab = parseKeysTab(searchParams.get("tab"));
  const [providers, setProviders] =
    useState<ProviderKeyStatus[]>(initialProviders);
  const [telegram, setTelegram] =
    useState<TelegramSettingsStatus>(initialTelegram);
  const [upstash, setUpstash] = useState<UpstashSettingsStatus>(initialUpstash);
  const [integrations, setIntegrations] =
    useState<IntegrationSettingsStatus>(initialIntegrations);

  const [inputKeys, setInputKeys] = useState<Record<string, string>>(() =>
    Object.fromEntries(initialProviders.map((p) => [p.provider, ""])),
  );
  const [integrationInputs, setIntegrationInputs] = useState<
    Record<IntegrationSecretKind, string>
  >({
    murf: "",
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

  const handleGenerateWebhookSecret = () => {
    const bytes = new Uint8Array(32);
    crypto.getRandomValues(bytes);
    const binary = Array.from(bytes, (byte) => String.fromCharCode(byte)).join(
      "",
    );
    const secret = btoa(binary)
      .replaceAll("+", "-")
      .replaceAll("/", "_")
      .replace(/=+$/g, "");
    handleTelegramInputChange("telegram_webhook", secret);
    setErrorMessage(null);
    setStatusMessage(
      "Generated a Telegram-safe webhook secret. Click Save to store it.",
    );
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
        setStatusMessage(
          `Removed database secret for ${label}. Runtime will fall back to environment variables if configured.`,
        );
        router.refresh();
      } else {
        setErrorMessage(res.error || `Failed to clear ${label} API key.`);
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
      isSecret: false,
      placeholder: "Enter random webhook secret (A-Z, a-z, 0-9, _, -)...",
      helpText:
        "Telegram only allows letters, numbers, underscores, and hyphens. A base64 paste from openssl (with +, /, or =) is rewritten automatically. Or use Generate.",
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
            className="flex items-center gap-2 rounded-lg border border-line-strong bg-ink/10 p-3 font-mono text-xs text-ink"
          >
            <Check className="size-4 shrink-0" aria-hidden="true" />
            <span>{statusMessage}</span>
          </div>
        )}
        {qstashScheduleStatus && (
          <div
            role="status"
            className={`rounded-lg border p-3 font-mono text-xs ${
              qstashScheduleStatus.registered
                ? "border-arc/40 bg-arc/10 text-arc"
                : qstashScheduleStatus.reason === "localhost" ||
                    qstashScheduleStatus.reason === "missing_token" ||
                    qstashScheduleStatus.reason === "missing_url"
                  ? "border-line-strong bg-ink/10 text-ink"
                  : "border-red/40 bg-red/10 text-red"
            }`}
          >
            {qstashScheduleStatus.message}
          </div>
        )}
        {webhookStatus && (
          <div
            role="status"
            className={`rounded-lg border p-3 font-mono text-xs ${
              webhookStatus.registered
                ? "border-arc/40 bg-arc/10 text-arc"
                : webhookStatus.reason === "localhost" ||
                    webhookStatus.reason === "missing_pair"
                  ? "border-line-strong bg-ink/10 text-ink"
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
          className="rounded-lg border border-red/40 bg-red/10 p-3 font-mono text-xs text-red"
        >
          {errorMessage}
        </div>
      )}

      {/* Security Architecture Banner */}
      <Card className="space-y-2 border-line bg-surface/40 p-4">
        <div className="flex items-center gap-2 text-ink">
          <Lock className="size-4" aria-hidden="true" />
          <h2 className="font-display text-sm font-bold tracking-wider uppercase">
            Zero-Exposure Key Architecture
          </h2>
        </div>
        <p className="font-mono text-xs/relaxed text-mute">
          Secrets are encrypted at rest with AES-256-GCM using a key derived
          from your server <code className="text-ink">AUTH_SECRET</code>.
          Ciphertext and masked credentials (AI keys, bot token, webhook secret)
          are never returned to the browser; only source status and the last
          four characters are shown. Your Telegram chat ID is shown in full
          after decryption so you can verify the allowlist. Database rows always
          take precedence over environment variables.
        </p>
      </Card>

      <KeysSectionTabs />

      {/* Section 1: AI Provider Keys (4 providers) */}
      <KeysTabPanel tabId="ai" activeTab={activeTab}>
        <section aria-labelledby="ai-providers-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <h2
                id="ai-providers-heading"
                className="font-display text-lg font-bold tracking-wider text-ink uppercase"
              >
                AI Provider Keys
              </h2>
              <p className="font-mono text-xs text-mute">
                Fast &amp; reasoning failover order: Groq · Gemini · Mistral ·
                OpenRouter
              </p>
            </div>
            <Badge className="border-arc/40 bg-arc/10 font-mono text-xs text-arc">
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
                  className="space-y-4 border-line p-5 transition-colors hover:border-line/80"
                >
                  <div className="flex flex-col gap-3 border-b border-line pb-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-line/20 text-ink">
                        <Key className="size-4 text-ink" aria-hidden="true" />
                      </div>
                      <div>
                        <h3
                          id={formHeadingId}
                          className="font-display text-base font-bold text-ink uppercase"
                        >
                          {item.name}
                        </h3>
                        <p className="font-mono text-xs text-mute">
                          {item.description}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {getSourceBadge(item.source)}
                      {item.updatedAt && (
                        <span className="hidden font-mono text-3xs text-mute sm:inline">
                          Saved {formatIstDate(item.updatedAt)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Status and Masked Preview */}
                  <div className="flex flex-col justify-between gap-2 rounded-md border border-line bg-surface/30 p-3 font-mono text-xs sm:flex-row sm:items-center">
                    <span className="text-mute">Current Resolution:</span>
                    <span className="font-bold text-ink">
                      {isConfigured ? (
                        <span className="text-ink">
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
                      className="block font-mono text-2xs tracking-wider text-mute uppercase"
                    >
                      {item.name} API Key
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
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
                        className="h-10 flex-1 border-line bg-bg font-mono text-xs text-ink"
                        disabled={isLoading}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={isLoading}
                        className="h-10 shrink-0 gap-1 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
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
                              className="h-10 gap-1 border border-line font-mono text-xs text-mute hover:border-red/40 hover:text-red"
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

            <V11ProvidersCard />
            <RunnerTokenCard />
          </div>
        </section>
      </KeysTabPanel>

      {/* Section 2: Voice Synthesis & Web Search Keys */}
      <KeysTabPanel tabId="voice" activeTab={activeTab}>
        <section aria-labelledby="voice-search-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <h2
                id="voice-search-heading"
                className="font-display text-lg font-bold tracking-wider text-ink uppercase"
              >
                Voice &amp; Web Search
              </h2>
              <p className="font-mono text-xs text-mute">
                Murf Falcon 2.1 TTS (Edge fallback) and Firecrawl MCP search.
                Database secrets override env.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <PlacesCard />
            {INTEGRATION_SECRET_KINDS.map((kind) => {
              const meta = integrations[kind];
              const isLoading = activeKeyLoading === kind && isPending;
              const isConfigured = meta.source !== "missing";
              const currentInput = integrationInputs[kind] || "";
              const inputId = `integration-input-${kind}`;
              const headingId = `integration-heading-${kind}`;
              const isMurf = kind === "murf";

              return (
                <Card
                  key={kind}
                  className="space-y-4 border-line p-5 transition-colors hover:border-line/80"
                >
                  <div className="flex flex-col gap-3 border-b border-line pb-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-line/20 text-ink">
                        {isMurf ? (
                          <Mic className="size-4 text-ink" aria-hidden="true" />
                        ) : (
                          <Globe
                            className="size-4 text-arc"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div>
                        <h3
                          id={headingId}
                          className="font-display text-base font-bold text-ink uppercase"
                        >
                          {meta.name}
                        </h3>
                        <p className="font-mono text-xs text-mute">
                          {meta.description}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {getSourceBadge(meta.source)}
                      {meta.updatedAt && (
                        <span className="hidden font-mono text-3xs text-mute sm:inline">
                          Saved {formatIstDate(meta.updatedAt)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-2 rounded-md border border-line bg-surface/30 p-3 font-mono text-xs sm:flex-row sm:items-center">
                    <span className="text-mute">Current Resolution:</span>
                    <span className="font-bold text-ink">
                      {isConfigured ? (
                        <span className="text-ink">
                          •••• •••• •••• {meta.lastFour}
                        </span>
                      ) : (
                        <span className="text-mute">
                          {isMurf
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
                      className="block font-mono text-2xs tracking-wider text-mute uppercase"
                    >
                      {meta.name} API Key
                    </label>
                    <div className="flex flex-col gap-2 sm:flex-row">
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
                        className="h-10 flex-1 border-line bg-bg font-mono text-xs text-ink"
                        disabled={isLoading}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={isLoading}
                        className="h-10 shrink-0 gap-1 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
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
                              className="h-10 gap-1 border border-line font-mono text-xs text-mute hover:border-red/40 hover:text-red"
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
                </Card>
              );
            })}

            <RunnerTokenCard />
          </div>
        </section>
      </KeysTabPanel>

      {/* Section 3: Upstash Redis & QStash */}
      <KeysTabPanel tabId="upstash" activeTab={activeTab}>
        <section aria-labelledby="upstash-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <h2
                id="upstash-heading"
                className="font-display text-lg font-bold tracking-wider text-ink uppercase"
              >
                Upstash Redis & QStash
              </h2>
              <p className="font-mono text-xs text-mute">
                Redis REST for LLM cooldowns. QStash replaces Vercel Hobby Cron
                with a 15-minute tick on /api/cron/jarvis. Values saved here
                override env.
              </p>
            </div>
            <Badge className="gap-1 border-line-strong bg-ink/10 font-mono text-xs text-ink">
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
                  className="space-y-4 border-line p-5 transition-colors hover:border-line/80"
                >
                  <div className="flex flex-col gap-3 border-b border-line pb-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-line/20 text-ink">
                        <Clock className="size-4 text-arc" aria-hidden="true" />
                      </div>
                      <div>
                        <h3
                          id={headingId}
                          className="font-display text-base font-bold text-ink uppercase"
                        >
                          {meta.name}
                        </h3>
                        <p className="font-mono text-xs text-mute">
                          {meta.description}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {getSourceBadge(meta.source)}
                      {meta.updatedAt && (
                        <span className="hidden font-mono text-3xs text-mute sm:inline">
                          Saved {formatIstDate(meta.updatedAt)}
                        </span>
                      )}
                    </div>
                  </div>

                  <div className="flex flex-col justify-between gap-2 rounded-md border border-line bg-surface/30 p-3 font-mono text-xs sm:flex-row sm:items-center">
                    <span className="text-mute">Current Resolution:</span>
                    <span className="font-bold text-ink">
                      {isConfigured ? (
                        isUrlField ? (
                          <span className="text-ink">
                            HTTPS URL •••• {meta.lastFour}
                          </span>
                        ) : (
                          <span className="text-ink">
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
                      className="block font-mono text-2xs tracking-wider text-mute uppercase"
                    >
                      {meta.name}
                    </label>
                    <p id={helpId} className="font-mono text-2xs text-mute/90">
                      {upstashHelp[kind]}
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row">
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
                        className="h-10 flex-1 border-line bg-bg font-mono text-xs text-ink"
                        disabled={isLoading}
                      />
                      <Button
                        type="submit"
                        size="sm"
                        disabled={isLoading}
                        className="h-10 shrink-0 gap-1 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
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
                              className="h-10 gap-1 border border-line font-mono text-xs text-mute hover:border-red/40 hover:text-red"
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

            <RunnerTokenCard />
          </div>
        </section>
      </KeysTabPanel>

      {/* Section 4: Telegram Bot Configuration (Keys-page-only) */}
      <KeysTabPanel tabId="telegram" activeTab={activeTab}>
        <section aria-labelledby="telegram-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <h2
                id="telegram-heading"
                className="font-display text-lg font-bold tracking-wider text-ink uppercase"
              >
                Telegram Bot Setup
              </h2>
              <p className="font-mono text-xs text-mute">
                Managed exclusively on this page. Saving Bot Token or Webhook
                Secret calls Telegram setWebhook on public HTTPS deployments.
              </p>
            </div>
            <Badge className="gap-1 border-line-strong bg-ink/10 font-mono text-xs text-ink">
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
                  className="space-y-4 border-line p-5 transition-colors hover:border-line/80"
                >
                  <div className="flex flex-col gap-3 border-b border-line pb-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                      <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-line/20 text-ink">
                        <MessageSquare
                          className="size-4 text-arc"
                          aria-hidden="true"
                        />
                      </div>
                      <div>
                        <h3
                          id={headingId}
                          className="font-display text-base font-bold text-ink uppercase"
                        >
                          {row.meta.name}
                        </h3>
                        <p className="font-mono text-xs text-mute">
                          {row.meta.description}
                        </p>
                      </div>
                    </div>

                    <div className="flex items-center gap-3">
                      {getSourceBadge(row.meta.source)}
                      {row.meta.updatedAt && (
                        <span className="hidden font-mono text-3xs text-mute sm:inline">
                          Saved {formatIstDate(row.meta.updatedAt)}
                        </span>
                      )}
                    </div>
                  </div>

                  {/* Current Resolution Preview */}
                  <div className="flex flex-col justify-between gap-2 rounded-md border border-line bg-surface/30 p-3 font-mono text-xs sm:flex-row sm:items-center">
                    <span className="text-mute">Current Resolution:</span>
                    <span className="font-bold text-ink">
                      {isConfigured ? (
                        row.kind === "telegram_chat" ? (
                          <span
                            className="text-ink"
                            data-testid="telegram-chat-id-value"
                          >
                            {telegram.chatId.chatId}
                          </span>
                        ) : (
                          <span
                            className="text-ink"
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
                      className="block font-mono text-2xs tracking-wider text-mute uppercase"
                    >
                      Telegram {row.meta.name}
                    </label>
                    <p id={helpId} className="font-mono text-2xs text-mute/90">
                      {row.helpText}
                    </p>
                    <div className="flex flex-col gap-2 sm:flex-row">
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
                        className="h-10 flex-1 border-line bg-bg font-mono text-xs text-ink"
                        disabled={isLoading}
                      />
                      {row.kind === "telegram_webhook" && (
                        <Button
                          type="button"
                          size="sm"
                          variant="ghost"
                          disabled={isLoading}
                          onClick={handleGenerateWebhookSecret}
                          className="h-10 shrink-0 border border-line font-mono text-xs text-ink"
                        >
                          Generate
                        </Button>
                      )}
                      <Button
                        type="submit"
                        size="sm"
                        disabled={isLoading}
                        className="h-10 shrink-0 gap-1 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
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
                        <span className="sr-only">
                          Telegram {row.meta.name}
                        </span>
                      </Button>

                      {row.meta.source === "database" && (
                        <ConfirmDialog
                          trigger={
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={isLoading}
                              className="h-10 gap-1 border border-line font-mono text-xs text-mute hover:border-red/40 hover:text-red"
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

            <Card className="space-y-4 border-line p-5">
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <h3 className="font-display text-base font-bold text-ink uppercase">
                    Register webhook
                  </h3>
                  <p className="font-mono text-xs text-mute">
                    Calls Telegram setWebhook with stored Bot Token and Webhook
                    Secret. Does not require re-pasting credentials.
                  </p>
                  {(() => {
                    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
                    const target = appUrl
                      ? `${appUrl.replace(/\/+$/, "")}/api/telegram/webhook`
                      : null;
                    return target ? (
                      <p className="mt-2 font-mono text-3xs break-all text-ink">
                        Target: {target}
                      </p>
                    ) : (
                      <p className="mt-2 font-mono text-3xs text-red">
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
                  className="h-10 shrink-0 gap-1 bg-arc font-mono text-xs font-bold text-bg hover:bg-arc/90"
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
      </KeysTabPanel>

      {/* Section 5: Integrations (Backblaze B2 Storage & Local Runner) */}
      <KeysTabPanel tabId="integrations" activeTab={activeTab}>
        <section aria-labelledby="integrations-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <h2
                id="integrations-heading"
                className="font-display text-lg font-bold tracking-wider text-ink uppercase"
              >
                Storage &amp; Runner Integrations
              </h2>
              <p className="font-mono text-xs text-mute">
                Backblaze B2 private S3 bucket and MacBook Stagehand Runner
                credentials.
              </p>
            </div>
          </div>

          <div className="space-y-4">
            <GoogleWorkspaceCard initialStatus={initialGoogleStatus} />
            <InngestKeysCard initialStatus={initialInngest} />
            <B2StorageCard initialStatus={initialB2Status} />
            <RunnerTokenCard />
          </div>
        </section>
      </KeysTabPanel>

      <KeysTabPanel tabId="browser" activeTab={activeTab}>
        <section aria-labelledby="browser-heading" className="space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
            <div>
              <h2
                id="browser-heading"
                className="font-display text-lg font-bold tracking-wider text-ink uppercase"
              >
                Browser
              </h2>
              <p className="font-mono text-xs text-mute">
                Kernel, Anchor, and Browserless keys plus Google Places
                settings.
              </p>
            </div>
            <Link
              href="/admin/settings/browser-logins"
              className="rounded-md border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink hover:border-line-strong"
            >
              Portal Logins &amp; 24h Vault →
            </Link>
          </div>
          <KernelCard />
          <AnchorCard />
          <BrowserlessCard />
          <PlacesCard />
        </section>
      </KeysTabPanel>
    </div>
  );
}

export function SettingsDashboard(props: SettingsDashboardProps) {
  return (
    <Suspense
      fallback={
        <div className="py-4 font-mono text-xs text-mute">Loading keys…</div>
      }
    >
      <SettingsDashboardBody {...props} />
    </Suspense>
  );
}
