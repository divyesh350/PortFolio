/**
 * @file settings-dashboard.tsx
 * @description Client dashboard for /admin/settings. Manages AES-256-GCM encrypted
 *              AI provider keys for Groq, Gemini, and OpenRouter.
 *
 * @responsibilities
 * - Render 3 provider key cards with source status (database, environment, missing).
 * - Display masked key previews (••••••••${lastFour}) without exposing raw secrets.
 * - Handle key encryption and saving via saveProviderSecretAction.
 * - Handle database secret clearing and environment fallback via clearProviderSecretAction.
 *
 * @dependencies
 * - src/components/ui/card.tsx
 * - src/components/ui/badge.tsx
 * - src/components/ui/button.tsx
 * - src/components/ui/input.tsx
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
import { Check, Key, Lock, RefreshCw, Shield, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import {
  clearProviderSecretAction,
  saveProviderSecretAction,
} from "@/server/actions/settings.actions";
import type { ProviderKeyStatus } from "@/server/jarvis/provider-secret-service";

interface SettingsDashboardProps {
  initialProviders: ProviderKeyStatus[];
}

export function SettingsDashboard({
  initialProviders,
}: SettingsDashboardProps) {
  const [providers, setProviders] =
    useState<ProviderKeyStatus[]>(initialProviders);
  const [inputKeys, setInputKeys] = useState<Record<string, string>>({
    groq: "",
    gemini: "",
    openrouter: "",
  });
  const [statusMessage, setStatusMessage] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [activeProviderLoading, setActiveProviderLoading] = useState<
    string | null
  >(null);
  const [isPending, startTransition] = useTransition();

  const handleInputChange = (provider: string, value: string) => {
    setInputKeys((prev) => ({ ...prev, [provider]: value }));
  };

  const handleSave = (provider: string) => {
    const key = inputKeys[provider]?.trim();
    if (!key) {
      setErrorMessage(`Please enter an API key for ${provider.toUpperCase()}.`);
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setActiveProviderLoading(provider);

    startTransition(async () => {
      const res = await saveProviderSecretAction(provider, key);
      setActiveProviderLoading(null);

      if (res.success && res.providers) {
        setProviders(res.providers);
        setInputKeys((prev) => ({ ...prev, [provider]: "" }));
        setStatusMessage(
          `Successfully encrypted and saved ${provider.toUpperCase()} API key in database.`,
        );
        setTimeout(() => setStatusMessage(null), 4000);
      } else {
        setErrorMessage(res.error || "Failed to save provider key.");
      }
    });
  };

  const handleClear = (provider: string) => {
    if (
      !window.confirm(
        `Remove stored database key for ${provider.toUpperCase()}? It will fall back to environment variables.`,
      )
    ) {
      return;
    }

    setErrorMessage(null);
    setStatusMessage(null);
    setActiveProviderLoading(provider);

    startTransition(async () => {
      const res = await clearProviderSecretAction(provider);
      setActiveProviderLoading(null);

      if (res.success && res.providers) {
        setProviders(res.providers);
        setStatusMessage(
          `Removed database secret for ${provider.toUpperCase()}. System will fall back to environment variables.`,
        );
        setTimeout(() => setStatusMessage(null), 4000);
      } else {
        setErrorMessage(res.error || "Failed to clear provider secret.");
      }
    });
  };

  const getSourceBadge = (source: string) => {
    switch (source) {
      case "database":
        return (
          <Badge className="border-gold/40 bg-gold/10 text-gold font-mono text-[11px] gap-1">
            <Lock className="size-3" /> Encrypted DB
          </Badge>
        );
      case "environment":
        return (
          <Badge className="border-arc/40 bg-arc/10 text-arc font-mono text-[11px] gap-1">
            <Shield className="size-3" /> Environment Var
          </Badge>
        );
      default:
        return (
          <Badge className="border-red/40 bg-red/10 text-red font-mono text-[11px]">
            Missing
          </Badge>
        );
    }
  };

  return (
    <div className="space-y-6">
      {/* Feedback Alerts */}
      {statusMessage && (
        <div className="flex items-center gap-2 rounded-lg border border-gold/40 bg-gold/10 p-3 text-xs font-mono text-gold">
          <Check className="size-4 shrink-0" />
          <span>{statusMessage}</span>
        </div>
      )}
      {errorMessage && (
        <div className="rounded-lg border border-red/40 bg-red/10 p-3 text-xs font-mono text-red">
          {errorMessage}
        </div>
      )}

      {/* Security Architecture Banner */}
      <Card className="border-line p-4 bg-surface/40 space-y-2">
        <div className="flex items-center gap-2 text-gold">
          <Lock className="size-4" />
          <h2 className="font-display text-sm font-bold uppercase tracking-wider">
            Zero-Exposure Key Architecture
          </h2>
        </div>
        <p className="text-xs text-mute font-mono leading-relaxed">
          Keys are encrypted at rest with AES-256-GCM using an encryption key
          derived from your server <code className="text-ink">AUTH_SECRET</code>
          . Ciphertext and plaintext are never transmitted back to the browser;
          only sanitized source status and the last four characters are
          displayed. The runtime resolves database keys first, falling back to
          environment variables.
        </p>
      </Card>

      {/* Provider Rows */}
      <div className="space-y-4">
        {providers.map((item) => {
          const isLoading =
            activeProviderLoading === item.provider && isPending;
          const isConfigured = item.source !== "missing";
          const currentInput = inputKeys[item.provider] || "";

          return (
            <Card
              key={item.provider}
              className="border-line p-5 space-y-4 hover:border-line/80 transition-colors"
            >
              <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 border-b border-line pb-3">
                <div className="flex items-center gap-3">
                  <div className="size-8 rounded-md border border-line bg-line/20 flex items-center justify-center text-ink shrink-0">
                    <Key className="size-4 text-gold" />
                  </div>
                  <div>
                    <h3 className="font-display text-base font-bold uppercase text-ink">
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
              <div className="flex flex-col sm:flex-row gap-2 pt-1">
                <Input
                  type="password"
                  placeholder={`Paste new ${item.name} API key...`}
                  value={currentInput}
                  onChange={(e) =>
                    handleInputChange(item.provider, e.target.value)
                  }
                  className="font-mono text-xs h-9 flex-1 border-line bg-bg text-ink"
                  disabled={isLoading}
                />
                <Button
                  type="button"
                  size="sm"
                  onClick={() => handleSave(item.provider)}
                  disabled={isLoading || !currentInput.trim()}
                  className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 shrink-0 h-9 gap-1"
                >
                  {isLoading ? (
                    <RefreshCw className="size-3.5 animate-spin" />
                  ) : (
                    <Lock className="size-3.5" />
                  )}
                  {isConfigured ? "Replace Key" : "Save Key"}
                </Button>

                {item.source === "database" && (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    onClick={() => handleClear(item.provider)}
                    disabled={isLoading}
                    className="border border-line text-mute hover:text-red hover:border-red/40 text-xs font-mono h-9 gap-1"
                  >
                    <Trash2 className="size-3.5" />
                    Clear DB Key
                  </Button>
                )}
              </div>
            </Card>
          );
        })}
      </div>
    </div>
  );
}
