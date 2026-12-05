/**
 * @file inngest-keys-card.tsx
 * @description Inngest single-deploy credentials & webhook sync panel on /admin/settings
 *              (Integrations tab). Manages AES-256-GCM encrypted Event Key, Signing Key,
 *              optional Fallback Signing Key, and optional Dev Mode override without needing
 *              manual Vercel env edits.
 *
 * @responsibilities
 * - Display masked/sanitized Inngest credential status across all 4 fields (`database` vs `environment` vs `missing`).
 * - Save encrypted credentials cleanly via `POST /api/admin/settings/inngest`.
 * - Test live Event Key reachability via `action: "test"` (`jarvis/health.ping`).
 * - Clear one or all stored DB keys with `ConfirmDialog` restoring env fallback.
 * - Display copyable `/api/inngest` serve URL for Inngest Cloud Sync App registration.
 *
 * @dependencies
 * - react: useState
 * - lucide-react: CheckCircle2, Copy, Check, Lock, RefreshCw, Trash2, Workflow
 * - @/components/ui/button, card, confirm-dialog, input
 *
 * @usedBy
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useState } from "react";
import {
  Check,
  CheckCircle2,
  Copy,
  Lock,
  RefreshCw,
  Trash2,
  Workflow,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import type {
  InngestSecretKind,
  InngestSettingsStatus,
} from "@/server/jarvis/jobs/inngest-secret-service";

const INNGEST_SECRET_KINDS: readonly InngestSecretKind[] = [
  "inngest_event_key",
  "inngest_signing_key",
  "inngest_signing_key_fallback",
  "inngest_dev",
] as const;

export interface SerializedInngestFieldStatus {
  kind: InngestSecretKind;
  name: string;
  description: string;
  sensitive: boolean;
  source: "database" | "environment" | "missing";
  lastFour: string | null;
  displayValue: string | null;
  updatedAt: string | null;
}

export interface SerializedInngestSettingsStatus {
  configured: boolean;
  canSend: boolean;
  canVerifyCallbacks: boolean;
  isDevMode: boolean;
  fields: Record<InngestSecretKind, SerializedInngestFieldStatus>;
}

function serializeClientInngestStatus(
  status: InngestSettingsStatus,
): SerializedInngestSettingsStatus {
  const fields = {} as Record<InngestSecretKind, SerializedInngestFieldStatus>;
  for (const kind of INNGEST_SECRET_KINDS) {
    const f = status.fields[kind];
    fields[kind] = {
      ...f,
      updatedAt: f.updatedAt ? new Date(f.updatedAt).toISOString() : null,
    };
  }
  return {
    configured: status.configured,
    canSend: status.canSend,
    canVerifyCallbacks: status.canVerifyCallbacks,
    isDevMode: status.isDevMode,
    fields,
  };
}

export function InngestKeysCard({
  initialStatus,
}: {
  initialStatus: SerializedInngestSettingsStatus;
}) {
  const [status, setStatus] =
    useState<SerializedInngestSettingsStatus>(initialStatus);
  const [inputs, setInputs] = useState<Record<InngestSecretKind, string>>({
    inngest_event_key: "",
    inngest_signing_key: "",
    inngest_signing_key_fallback: "",
    inngest_dev: initialStatus.fields.inngest_dev.displayValue ?? "",
  });

  const [busyAction, setBusyAction] = useState<
    "save" | "test" | "clear" | null
  >(null);
  const [copiedServeUrl, setCopiedServeUrl] = useState(false);
  const [banner, setBanner] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const hasAnyDbField = INNGEST_SECRET_KINDS.some(
    (k) => status.fields[k].source === "database",
  );

  const serveUrl = (() => {
    const appUrl = process.env.NEXT_PUBLIC_APP_URL?.trim();
    if (appUrl) return `${appUrl.replace(/\/+$/, "")}/api/inngest`;
    if (typeof window !== "undefined") {
      return `${window.location.origin}/api/inngest`;
    }
    return "/api/inngest";
  })();

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction("save");
    setBanner(null);

    try {
      const res = await fetch("/api/admin/settings/inngest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          ...inputs,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed saving Inngest credentials.");
      }
      if (json.status) {
        const next = serializeClientInngestStatus(
          json.status as InngestSettingsStatus,
        );
        setStatus(next);
        setInputs((prev) => ({
          ...prev,
          inngest_event_key: "",
          inngest_signing_key: "",
          inngest_signing_key_fallback: "",
          inngest_dev: next.fields.inngest_dev.displayValue ?? prev.inngest_dev,
        }));
      }
      setBanner({
        type: "ok",
        text: "Inngest credentials encrypted and saved in database (active immediately across /api/inngest & dispatcher).",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to save Inngest credentials.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTest() {
    setBusyAction("test");
    setBanner(null);
    try {
      const res = await fetch("/api/admin/settings/inngest", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          inngest_event_key: inputs.inngest_event_key || undefined,
          inngest_signing_key: inputs.inngest_signing_key || undefined,
          inngest_dev: inputs.inngest_dev || undefined,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "Inngest Event Key probe failed.");
      }
      const signingNote = json.hasSigningKey
        ? "Signing key armed for webhook verification."
        : "Note: add Inngest Signing Key before syncing /api/inngest in Cloud.";
      setBanner({
        type: "ok",
        text: `Inngest ${json.mode.toUpperCase()} Event API OK in ${json.latencyMs} ms. ${signingNote}`,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Inngest Event Key check failed.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleClear(kind?: InngestSecretKind) {
    setBusyAction("clear");
    setBanner(null);
    try {
      const res = await fetch("/api/admin/settings/inngest", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(kind ? { kind } : {}),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed clearing Inngest secrets.");
      }
      if (json.status) {
        const next = serializeClientInngestStatus(
          json.status as InngestSettingsStatus,
        );
        setStatus(next);
        setInputs({
          inngest_event_key: "",
          inngest_signing_key: "",
          inngest_signing_key_fallback: "",
          inngest_dev: next.fields.inngest_dev.displayValue ?? "",
        });
      }
      setBanner({
        type: "ok",
        text: kind
          ? `Cleared database secret for ${status.fields[kind].name} (env fallback restored if set).`
          : "Cleared all stored database Inngest secrets (env fallback restored if set).",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to clear Inngest credentials.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleCopyServeUrl() {
    try {
      await navigator.clipboard.writeText(serveUrl);
      setCopiedServeUrl(true);
      setTimeout(() => setCopiedServeUrl(false), 2000);
    } catch {
      // Ignore clipboard failure
    }
  }

  return (
    <Card className="space-y-5 border-line p-5">
      <div className="flex flex-col gap-3 border-b border-line pb-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-3">
          <div className="flex size-9 shrink-0 items-center justify-center rounded-md border border-line-strong bg-ink/10 text-ink">
            <Workflow className="size-4" aria-hidden="true" />
          </div>
          <div>
            <div className="flex flex-wrap items-center gap-2">
              <h3 className="font-display text-base font-bold text-ink uppercase">
                Inngest Durable Pipelines
              </h3>
              <span
                className={`rounded-full border px-2.5 py-0.5 font-mono text-3xs uppercase ${
                  status.configured
                    ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
                    : status.canSend
                      ? "border-cd-line-strong bg-cd-surface-2 text-cd-text"
                      : "border-cd-line-strong bg-cd-surface-2 text-cd-text"
                }`}
              >
                {status.isDevMode
                  ? "Dev Server Mode"
                  : status.configured
                    ? "Cloud Armed"
                    : status.canSend
                      ? "Missing Signing Key"
                      : "Inline Fallback Mode"}
              </span>
            </div>
            <p className="mt-0.5 font-mono text-xs text-mute">
              Single-deploy step-memoized workflows (50k free steps/mo) served
              at <span className="text-ink">/api/inngest</span>. Saved keys
              override environment variables cleanly.
            </p>
          </div>
        </div>
      </div>

      {/* Sync Endpoint Helper Box */}
      <div className="flex flex-col gap-2 rounded-lg border border-line bg-bg/70 p-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="min-w-0 space-y-0.5">
          <p className="font-mono text-3xs tracking-wider text-mute uppercase">
            Inngest Cloud Sync URL (Apps -&gt; Sync App)
          </p>
          <p className="font-mono text-xs break-all text-ink">{serveUrl}</p>
        </div>
        <Button
          type="button"
          size="sm"
          variant="ghost"
          onClick={handleCopyServeUrl}
          className="h-8 shrink-0 gap-1.5 border border-line font-mono text-xs text-ink hover:border-ink/40"
        >
          {copiedServeUrl ? (
            <>
              <Check className="size-3.5 text-emerald-400" />
              Copied
            </>
          ) : (
            <>
              <Copy className="size-3.5" />
              Copy Serve URL
            </>
          )}
        </Button>
      </div>

      {banner && (
        <div
          role="status"
          className={`rounded-lg border px-3 py-2 font-mono text-xs ${
            banner.type === "ok"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : "border-red/40 bg-red/10 text-red"
          }`}
        >
          {banner.text}
        </div>
      )}

      <form onSubmit={handleSave} className="space-y-4">
        <div className="grid grid-cols-1 gap-4 md:grid-cols-2">
          {INNGEST_SECRET_KINDS.map((kind) => {
            const field = status.fields[kind];
            const placeholder =
              kind === "inngest_event_key"
                ? "Paste Inngest Event Key"
                : kind === "inngest_signing_key"
                  ? "signkey-prod-xxxxxxxxxxxxxxxx"
                  : kind === "inngest_signing_key_fallback"
                    ? "signkey-prod-xxxxxxxxxxxxxxxx (optional)"
                    : "0 (Cloud) or 1 / http://127.0.0.1:8288";

            return (
              <div
                key={kind}
                className="space-y-2 rounded-lg border border-line bg-surface/30 p-3.5"
              >
                <div className="flex flex-wrap items-center justify-between gap-1.5">
                  <label
                    htmlFor={`inngest-field-${kind}`}
                    className="font-mono text-2xs font-bold tracking-wider text-ink uppercase"
                  >
                    {field.name}
                  </label>
                  <div className="flex items-center gap-1.5">
                    <span
                      className={`rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase ${
                        field.source === "database"
                          ? "border-line-strong bg-ink/10 text-ink"
                          : field.source === "environment"
                            ? "border-arc/40 bg-arc/10 text-arc"
                            : "border-red/35 bg-red/10 text-red"
                      }`}
                    >
                      {field.source === "database"
                        ? "Encrypted DB"
                        : field.source === "environment"
                          ? "Environment Var"
                          : "Missing"}
                    </span>
                    {field.source === "database" && (
                      <button
                        type="button"
                        disabled={busyAction !== null}
                        onClick={() => handleClear(kind)}
                        title={`Clear DB secret for ${field.name}`}
                        className="rounded-sm border border-line px-1.5 py-0.5 font-mono text-3xs text-mute hover:border-red/40 hover:text-red"
                      >
                        Clear
                      </button>
                    )}
                  </div>
                </div>

                <p className="font-mono text-2xs text-mute">
                  {field.description}
                </p>

                <div className="font-mono text-2xs text-ink">
                  {field.source === "missing" ? (
                    <span className="text-mute">No value stored</span>
                  ) : field.sensitive ? (
                    <span>Current: •••• •••• {field.lastFour}</span>
                  ) : (
                    <span>Current: {field.displayValue ?? field.lastFour}</span>
                  )}
                </div>

                <Input
                  id={`inngest-field-${kind}`}
                  name={kind}
                  type={field.sensitive ? "password" : "text"}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  placeholder={placeholder}
                  value={inputs[kind]}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      [kind]: e.target.value,
                    }))
                  }
                  disabled={busyAction !== null}
                  className="h-9 border-line bg-bg font-mono text-xs text-ink"
                />
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2 border-t border-line pt-2">
          <Button
            type="submit"
            size="sm"
            disabled={busyAction !== null}
            className="gap-1.5 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
          >
            {busyAction === "save" ? (
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Lock className="size-3.5" aria-hidden="true" />
            )}
            Save Inngest Keys
          </Button>

          <Button
            type="button"
            size="sm"
            variant="ghost"
            disabled={busyAction !== null}
            onClick={handleTest}
            className="gap-1.5 border border-line font-mono text-xs text-ink hover:border-arc/60"
          >
            {busyAction === "test" ? (
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="size-3.5 text-arc" aria-hidden="true" />
            )}
            Test Event Key
          </Button>

          {hasAnyDbField && (
            <ConfirmDialog
              trigger={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busyAction !== null}
                  className="gap-1.5 border border-line font-mono text-xs text-mute hover:border-red/40 hover:text-red"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  Clear DB Keys
                </Button>
              }
              title="Clear Inngest DB Keys?"
              description="Remove all encrypted Inngest secrets from the database? Execution will fall back to Vercel environment variables if set, or inline mode."
              onConfirm={() => handleClear()}
            />
          )}
        </div>
      </form>
    </Card>
  );
}
