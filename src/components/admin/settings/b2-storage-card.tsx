/**
 * @file b2-storage-card.tsx
 * @description Backblaze B2 S3-compatible private object storage configuration card on
 *              /admin/settings (Integrations tab). Supports saving AES-256-GCM credentials,
 *              clearing DB keys, running live HeadBucketCommand checks, and executing
 *              one-time Neon-to-B2 binary backfill for Resumes & Runner Proofs.
 *
 * @responsibilities
 * - Display masked/sanitized B2 configuration status across all 5 fields.
 * - Save encrypted credentials via POST /api/admin/settings/b2.
 * - Test bucket reachability via HeadBucketCommand (`action: "test"`).
 * - Trigger one-time Neon-to-B2 migration via POST /api/admin/settings/b2/migrate.
 *
 * @dependencies
 * - react: useState
 * - lucide-react: CheckCircle2, Database, HardDrive, Lock, RefreshCw, Trash2
 * - @/components/ui/button, card, confirm-dialog, input
 *
 * @usedBy
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

"use client";

import React, { useState } from "react";
import {
  CheckCircle2,
  Database,
  HardDrive,
  Lock,
  RefreshCw,
  Trash2,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import type {
  B2SecretKind,
  B2SettingsStatus,
} from "@/server/jarvis/storage/b2-secret-service";

const B2_SECRET_KINDS: readonly B2SecretKind[] = [
  "b2_endpoint",
  "b2_region",
  "b2_bucket",
  "b2_key_id",
  "b2_app_key",
] as const;

export interface SerializedB2FieldStatus {
  kind: B2SecretKind;
  name: string;
  description: string;
  sensitive: boolean;
  source: "database" | "environment" | "missing";
  lastFour: string | null;
  displayValue: string | null;
  updatedAt: string | null;
}

export interface SerializedB2SettingsStatus {
  configured: boolean;
  fields: Record<B2SecretKind, SerializedB2FieldStatus>;
}

export function serializeB2Status(
  status: B2SettingsStatus,
): SerializedB2SettingsStatus {
  const fields = {} as Record<B2SecretKind, SerializedB2FieldStatus>;
  for (const kind of B2_SECRET_KINDS) {
    const f = status.fields[kind];
    fields[kind] = {
      ...f,
      updatedAt: f.updatedAt ? new Date(f.updatedAt).toISOString() : null,
    };
  }
  return {
    configured: status.configured,
    fields,
  };
}

export function B2StorageCard({
  initialStatus,
}: {
  initialStatus: SerializedB2SettingsStatus;
}) {
  const [status, setStatus] =
    useState<SerializedB2SettingsStatus>(initialStatus);
  const [inputs, setInputs] = useState<Record<B2SecretKind, string>>({
    b2_endpoint: initialStatus.fields.b2_endpoint.displayValue ?? "",
    b2_region: initialStatus.fields.b2_region.displayValue ?? "",
    b2_bucket: initialStatus.fields.b2_bucket.displayValue ?? "",
    b2_key_id: "",
    b2_app_key: "",
  });

  const [busyAction, setBusyAction] = useState<
    "save" | "test" | "clear" | "migrate" | null
  >(null);
  const [banner, setBanner] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const hasAnyDbField = B2_SECRET_KINDS.some(
    (k) => status.fields[k].source === "database",
  );

  async function handleSave(e: React.FormEvent) {
    e.preventDefault();
    setBusyAction("save");
    setBanner(null);

    try {
      const res = await fetch("/api/admin/settings/b2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          ...inputs,
        }),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed saving B2 credentials.");
      }
      if (json.status) {
        const next = serializeB2Status(json.status as B2SettingsStatus);
        setStatus(next);
        setInputs((prev) => ({
          ...prev,
          b2_key_id: "",
          b2_app_key: "",
        }));
      }
      setBanner({
        type: "ok",
        text: "Backblaze B2 credentials encrypted and saved in database.",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to save Backblaze B2 credentials.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTest() {
    setBusyAction("test");
    setBanner(null);
    try {
      const res = await fetch("/api/admin/settings/b2", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          ...inputs,
        }),
      });
      const json = await res.json();
      if (!res.ok || !json.ok) {
        throw new Error(json.error || "HeadBucket connection check failed.");
      }
      setBanner({
        type: "ok",
        text: `HeadBucket OK — connected to private bucket "${json.bucket}" (${json.region}) in ${json.latencyMs} ms.`,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Backblaze B2 connection failed.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleClearAll() {
    setBusyAction("clear");
    setBanner(null);
    try {
      const res = await fetch("/api/admin/settings/b2", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({}),
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Failed clearing B2 secrets.");
      }
      if (json.status) {
        const next = serializeB2Status(json.status as B2SettingsStatus);
        setStatus(next);
        setInputs({
          b2_endpoint: next.fields.b2_endpoint.displayValue ?? "",
          b2_region: next.fields.b2_region.displayValue ?? "",
          b2_bucket: next.fields.b2_bucket.displayValue ?? "",
          b2_key_id: "",
          b2_app_key: "",
        });
      }
      setBanner({
        type: "ok",
        text: "Cleared stored database B2 secrets (env fallback restored if set).",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to clear B2 credentials.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleMigrate() {
    setBusyAction("migrate");
    setBanner(null);
    try {
      const res = await fetch("/api/admin/settings/b2/migrate", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) {
        throw new Error(json.error || "Migration failed.");
      }
      const errNote =
        Array.isArray(json.errors) && json.errors.length > 0
          ? ` Warnings: ${json.errors.join("; ")}`
          : "";
      setBanner({
        type: json.errors?.length ? "error" : "ok",
        text: `Backfilled ${json.migratedResumes ?? 0} resume PDF(s) and ${json.migratedProofs ?? 0} job proof screenshot(s) to Backblaze B2.${errNote}`,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error ? err.message : "Neon-to-B2 backfill failed.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <Card className="border-line p-5 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-3">
        <div className="flex items-center gap-3">
          <div className="size-8 rounded-md border border-line bg-line/20 flex items-center justify-center shrink-0">
            <HardDrive className="size-4 text-gold" aria-hidden="true" />
          </div>
          <div>
            <h3 className="font-display text-base font-bold uppercase text-ink">
              Backblaze B2 Private Object Storage
            </h3>
            <p className="text-xs font-mono text-mute">
              Offloads Resume PDFs, Brain uploads, Runner proof screenshots
              &amp; Living Training artifacts to a private S3-compatible bucket
              (zero per-object ACLs).
            </p>
          </div>
        </div>

        <span
          className={`self-start rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase ${
            status.configured
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
              : "border-amber-500/40 bg-amber-500/10 text-amber-300"
          }`}
        >
          {status.configured ? "Configured" : "Incomplete"}
        </span>
      </div>

      {banner && (
        <div
          role="status"
          className={`rounded-lg border px-3.5 py-2.5 font-mono text-xs ${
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
          {B2_SECRET_KINDS.map((kind) => {
            const field = status.fields[kind];
            const inputId = `b2-input-${kind}`;
            return (
              <div key={kind} className="space-y-1.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor={inputId}
                    className="block font-mono text-[11px] uppercase tracking-wider text-mute"
                  >
                    {field.name}
                  </label>
                  <span className="font-mono text-[10px] text-gold">
                    {field.source !== "missing"
                      ? field.sensitive
                        ? `${field.source} (•••• ${field.lastFour})`
                        : `${field.source}`
                      : "missing"}
                  </span>
                </div>
                <Input
                  id={inputId}
                  name={kind}
                  type={field.sensitive ? "password" : "text"}
                  autoComplete="off"
                  autoCorrect="off"
                  autoCapitalize="none"
                  spellCheck={false}
                  value={inputs[kind]}
                  onChange={(e) =>
                    setInputs((prev) => ({
                      ...prev,
                      [kind]: e.target.value,
                    }))
                  }
                  placeholder={
                    field.sensitive && field.lastFour
                      ? `Saved (•••• ${field.lastFour}) — paste to replace`
                      : kind === "b2_endpoint"
                        ? "https://s3.us-west-004.backblazeb2.com"
                        : kind === "b2_region"
                          ? "us-west-004"
                          : kind === "b2_bucket"
                            ? "divyesh-jarvis-vault"
                            : "Paste encrypted key..."
                  }
                  className="font-mono text-xs h-10 border-line bg-bg text-ink"
                  disabled={busyAction !== null}
                />
                <p className="text-[10px] font-mono text-mute">
                  {field.description}
                </p>
              </div>
            );
          })}
        </div>

        <div className="flex flex-wrap items-center gap-2.5 pt-2 border-t border-line">
          <Button
            type="submit"
            size="sm"
            disabled={busyAction !== null}
            className="bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90 h-9 gap-1.5"
          >
            {busyAction === "save" ? (
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Lock className="size-3.5" aria-hidden="true" />
            )}
            Save Credentials
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={busyAction !== null}
            onClick={() => void handleTest()}
            className="border border-arc/50 bg-arc/10 text-arc hover:bg-arc/20 font-mono text-xs h-9 gap-1.5"
          >
            {busyAction === "test" ? (
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <CheckCircle2 className="size-3.5" aria-hidden="true" />
            )}
            Test B2 Connection
          </Button>

          <Button
            type="button"
            size="sm"
            disabled={busyAction !== null || !status.configured}
            onClick={() => void handleMigrate()}
            className="border border-emerald-500/40 bg-emerald-500/10 text-emerald-300 hover:bg-emerald-500/20 font-mono text-xs h-9 gap-1.5"
          >
            {busyAction === "migrate" ? (
              <RefreshCw className="size-3.5 animate-spin" aria-hidden="true" />
            ) : (
              <Database className="size-3.5" aria-hidden="true" />
            )}
            Migrate Existing Neon Files to B2
          </Button>

          {hasAnyDbField && (
            <ConfirmDialog
              trigger={
                <Button
                  type="button"
                  size="sm"
                  variant="ghost"
                  disabled={busyAction !== null}
                  className="border border-line text-mute hover:text-red hover:border-red/40 font-mono text-xs h-9 gap-1.5"
                >
                  <Trash2 className="size-3.5" aria-hidden="true" />
                  Clear DB Secrets
                </Button>
              }
              title="Clear Backblaze B2 Database Secrets?"
              description="Removes all stored B2 credentials from the database. Runtime will fall back to B2_* environment variables if present, or store new uploads in Neon."
              onConfirm={() => void handleClearAll()}
            />
          )}
        </div>
      </form>
    </Card>
  );
}
