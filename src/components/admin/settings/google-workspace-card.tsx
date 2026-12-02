/**
 * @file google-workspace-card.tsx
 * @description Admin Google Workspace OAuth2 configuration card on `/admin/settings`
 *              (Integrations tab). Stores AES-256-GCM encrypted OAuth Client ID & Secret,
 *              launches CSRF-signed Google OAuth2 connect flow, tests live Calendar access,
 *              and supports clean disconnect without ever exposing refresh tokens.
 *
 * @responsibilities
 * - Display masked Google Client ID/Secret status, connected email, and synced JARVIS Calendar ID.
 * - Surface OAuth redirect query banners (`?google=connected|error|invalid_state|missing_credentials`).
 * - Save OAuth credentials via `POST /api/admin/settings/google`.
 * - Test live Google REST connectivity and handle OAuth disconnect / key wipe via ConfirmDialog.
 *
 * @dependencies
 * - react, next/navigation
 * - lucide-react: Calendar, CheckCircle2, ExternalLink, Lock, Mail, RefreshCw, Shield, Trash2
 * - @/components/ui/badge, button, card, confirm-dialog, input
 * - @/server/jarvis/google/google-auth: GoogleWorkspaceStatus
 *
 * @usedBy
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-12-01
 */

"use client";

import React, { useMemo, useState } from "react";
import { useSearchParams } from "next/navigation";
import {
  Calendar,
  CheckCircle2,
  ExternalLink,
  Lock,
  Mail,
  RefreshCw,
  Shield,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { Input } from "@/components/ui/input";
import type { GoogleWorkspaceStatus } from "@/server/jarvis/google/google-auth";

export type SerializedGoogleWorkspaceStatus = Omit<
  GoogleWorkspaceStatus,
  "scopes"
> & {
  scopes: string[];
};

export function GoogleWorkspaceCard({
  initialStatus,
}: {
  initialStatus: SerializedGoogleWorkspaceStatus;
}) {
  const searchParams = useSearchParams();
  const [status, setStatus] =
    useState<SerializedGoogleWorkspaceStatus>(initialStatus);
  const [clientId, setClientId] = useState("");
  const [clientSecret, setClientSecret] = useState("");
  const [busyAction, setBusyAction] = useState<
    "save" | "test" | "disconnect" | "clear" | null
  >(null);
  const [banner, setBanner] = useState<{
    type: "ok" | "error";
    text: string;
  } | null>(null);

  const oauthRedirectBanner = useMemo(() => {
    const flag = searchParams.get("google");
    const reason = searchParams.get("reason");
    if (!flag) return null;
    if (flag === "connected") {
      return {
        type: "ok" as const,
        text: "Google Workspace connected. Calendar & read/draft Gmail tools are active.",
      };
    }
    if (flag === "missing_credentials") {
      return {
        type: "error" as const,
        text: "Save Google OAuth Client ID and Client Secret first before connecting.",
      };
    }
    if (flag === "invalid_state") {
      return {
        type: "error" as const,
        text: "OAuth CSRF state check failed or expired. Please retry connecting.",
      };
    }
    return {
      type: "error" as const,
      text: reason
        ? `Google OAuth failed: ${reason}`
        : "Google Workspace authorization did not complete.",
    };
  }, [searchParams]);

  const activeBanner = banner ?? oauthRedirectBanner;

  async function handleSaveCredentials(e: React.FormEvent) {
    e.preventDefault();
    if (!clientId.trim() && !clientSecret.trim()) return;
    setBusyAction("save");
    setBanner(null);

    try {
      const res = await fetch("/api/admin/settings/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save_credentials",
          ...(clientId.trim() ? { google_client_id: clientId.trim() } : {}),
          ...(clientSecret.trim()
            ? { google_client_secret: clientSecret.trim() }
            : {}),
        }),
      });
      const json = (await res.json()) as {
        status?: SerializedGoogleWorkspaceStatus;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(
          json.error || "Failed saving Google OAuth credentials.",
        );
      }
      if (json.status) setStatus(json.status);
      setClientId("");
      setClientSecret("");
      setBanner({
        type: "ok",
        text: "Google OAuth Client credentials encrypted and saved in database.",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text:
          err instanceof Error
            ? err.message
            : "Failed to save Google credentials.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleTestConnection() {
    setBusyAction("test");
    setBanner(null);
    try {
      const res = await fetch("/api/admin/settings/google", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "test" }),
      });
      const json = (await res.json()) as {
        ok?: boolean;
        connectedEmail?: string | null;
        latencyMs?: number;
        error?: string;
        status?: SerializedGoogleWorkspaceStatus;
      };
      if (!res.ok || !json.ok) {
        throw new Error(
          json.error || "Google Workspace connectivity test failed.",
        );
      }
      if (json.status) setStatus(json.status);
      setBanner({
        type: "ok",
        text: `Google Calendar & Gmail reachable${json.connectedEmail ? ` as ${json.connectedEmail}` : ""} (${json.latencyMs ?? 0} ms).`,
      });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Connectivity check failed.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  async function handleDelete(scope: "connection" | "all") {
    setBusyAction(scope === "all" ? "clear" : "disconnect");
    setBanner(null);
    try {
      const res = await fetch("/api/admin/settings/google", {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope }),
      });
      const json = (await res.json()) as {
        status?: SerializedGoogleWorkspaceStatus;
        error?: string;
      };
      if (!res.ok) {
        throw new Error(json.error || "Failed clearing Google Workspace.");
      }
      if (json.status) setStatus(json.status);
      setBanner({
        type: "ok",
        text:
          scope === "all"
            ? "Cleared Google OAuth client credentials and refresh token."
            : "Disconnected Google Workspace OAuth session.",
      });
    } catch (err) {
      setBanner({
        type: "error",
        text: err instanceof Error ? err.message : "Disconnect failed.",
      });
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <Card className="border-line p-5 space-y-5">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
        <div className="space-y-1">
          <div className="flex flex-wrap items-center gap-2">
            <Calendar className="size-4 text-arc" aria-hidden="true" />
            <h3 className="font-display text-base font-bold uppercase text-ink">
              Google Workspace (Calendar &amp; Gmail Read/Draft)
            </h3>
            {status.connected ? (
              <Badge className="border-emerald/45 bg-emerald/15 text-emerald font-mono text-[10px]">
                <CheckCircle2 className="size-3 mr-1" aria-hidden="true" />
                Connected
              </Badge>
            ) : status.credentialsConfigured ? (
              <Badge className="border-amber/45 bg-amber/15 text-amber font-mono text-[10px]">
                Awaiting OAuth Sign-In
              </Badge>
            ) : (
              <Badge className="border-line bg-bg text-mute font-mono text-[10px]">
                Not Configured
              </Badge>
            )}
          </div>
          <p className="text-xs font-mono text-mute leading-relaxed">
            Syncs secondary &ldquo;JARVIS OS&rdquo; calendar schedule blocks,
            enriches Morning Briefings, and lets JARVIS read unread threads or
            save Gmail drafts. Zero autonomous send scope (`gmail.send`
            blocked).
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2 shrink-0">
          {status.credentialsConfigured && (
            <a
              href="/api/admin/settings/google/connect"
              data-testid="google-connect-link"
              className="inline-flex h-9 items-center gap-1.5 rounded-lg bg-arc px-3 font-mono text-xs font-bold text-bg hover:bg-arc/90 transition-colors focus-visible:outline-2 focus-visible:outline-arc"
            >
              <ExternalLink className="size-3.5" aria-hidden="true" />
              {status.connected ? "Reconnect Google" : "Connect Google"}
            </a>
          )}
          {status.connected && (
            <Button
              type="button"
              size="sm"
              variant="default"
              disabled={busyAction !== null}
              onClick={handleTestConnection}
              className="h-9 border-line font-mono text-xs gap-1.5"
            >
              <RefreshCw
                className={`size-3.5 ${busyAction === "test" ? "animate-spin" : ""}`}
                aria-hidden="true"
              />
              Test Read
            </Button>
          )}
        </div>
      </div>

      {activeBanner && (
        <div
          role="status"
          aria-live="polite"
          className={
            activeBanner.type === "ok"
              ? "rounded-lg border border-emerald/40 bg-emerald/10 px-3 py-2 text-xs font-mono text-emerald"
              : "rounded-lg border border-danger/40 bg-danger/10 px-3 py-2 text-xs font-mono text-danger"
          }
        >
          {activeBanner.text}
        </div>
      )}

      {/* Connected Metadata Grid */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-lg border border-line bg-bg/60 p-3 space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-mute">
            <Mail className="size-3" aria-hidden="true" />
            Connected Account
          </div>
          <p className="text-xs font-mono text-ink truncate">
            {status.connectedEmail ?? "Not linked yet"}
          </p>
        </div>

        <div className="rounded-lg border border-line bg-bg/60 p-3 space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-mute">
            <Calendar className="size-3" aria-hidden="true" />
            Synced Calendar
          </div>
          <p className="text-xs font-mono text-ink truncate">
            {status.calendarSyncId
              ? "JARVIS OS (Active)"
              : "Pending first sync"}
          </p>
        </div>

        <div className="rounded-lg border border-line bg-bg/60 p-3 space-y-1">
          <div className="flex items-center gap-1.5 text-[10px] font-mono uppercase tracking-wider text-mute">
            <Shield className="size-3" aria-hidden="true" />
            Security Guard
          </div>
          <p className="text-xs font-mono text-emerald">
            Read &amp; Draft Only (No Send)
          </p>
        </div>
      </div>

      {/* Encrypted OAuth Client ID & Secret Form */}
      <form
        onSubmit={handleSaveCredentials}
        className="space-y-3 border-t border-line pt-4"
      >
        <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
          <div className="space-y-1.5">
            <label
              htmlFor="google-client-id-input"
              className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-ink-soft"
            >
              <span>OAuth Client ID</span>
              <span className="text-[10px] text-mute">
                {status.sources.google_client_id === "database"
                  ? `DB ••••${status.clientIdLastFour ?? ""}`
                  : status.sources.google_client_id === "environment"
                    ? "ENV"
                    : "Missing"}
              </span>
            </label>
            <Input
              id="google-client-id-input"
              name="google_client_id"
              value={clientId}
              onChange={(e) => setClientId(e.target.value)}
              placeholder="xxxxxxxxxx.apps.googleusercontent.com"
              autoComplete="off"
              className="font-mono text-xs"
            />
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="google-client-secret-input"
              className="flex items-center justify-between text-[11px] font-mono uppercase tracking-wider text-ink-soft"
            >
              <span>OAuth Client Secret</span>
              <span className="text-[10px] text-mute">
                {status.sources.google_client_secret === "database"
                  ? "DB Encrypted"
                  : status.sources.google_client_secret === "environment"
                    ? "ENV"
                    : "Missing"}
              </span>
            </label>
            <Input
              id="google-client-secret-input"
              name="google_client_secret"
              type="password"
              value={clientSecret}
              onChange={(e) => setClientSecret(e.target.value)}
              placeholder="GOCSPX-..."
              autoComplete="new-password"
              className="font-mono text-xs"
            />
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-2">
          <p className="flex items-center gap-1.5 text-[11px] font-mono text-mute">
            <Lock className="size-3 shrink-0" aria-hidden="true" />
            AES-256-GCM encrypted in ProviderSecret; excluded from AI key ring.
          </p>

          <div className="flex flex-wrap items-center gap-2">
            {status.hasRefreshToken && (
              <ConfirmDialog
                title="Disconnect Google Workspace?"
                description="This revokes your active Google OAuth refresh token while keeping your OAuth Client ID and Secret configured."
                onConfirm={() => void handleDelete("connection")}
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    disabled={busyAction !== null}
                    className="h-9 border-line font-mono text-xs text-danger hover:border-danger/60 gap-1"
                  >
                    Disconnect OAuth
                  </Button>
                }
              />
            )}
            {(status.sources.google_client_id === "database" ||
              status.sources.google_client_secret === "database") && (
              <ConfirmDialog
                title="Clear Google Workspace Credentials?"
                description="This revokes your Google refresh token and deletes your stored OAuth Client ID and Client Secret."
                onConfirm={() => void handleDelete("all")}
                trigger={
                  <Button
                    type="button"
                    size="sm"
                    variant="default"
                    disabled={busyAction !== null}
                    className="h-9 border-line font-mono text-xs text-mute hover:text-danger gap-1"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    Clear Keys
                  </Button>
                }
              />
            )}
            <Button
              type="submit"
              size="sm"
              disabled={
                busyAction !== null ||
                (!clientId.trim() && !clientSecret.trim())
              }
              className="h-9 bg-gold text-bg font-mono text-xs font-bold hover:bg-gold/90"
            >
              {busyAction === "save" ? "Saving..." : "Save Credentials"}
            </Button>
          </div>
        </div>
      </form>
    </Card>
  );
}
