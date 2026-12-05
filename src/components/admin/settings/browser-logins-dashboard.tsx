/**
 * @file browser-logins-dashboard.tsx
 * @description Monochrome Command Deck management UI for `/admin/settings/browser-logins`.
 *              Handles per-portal login status (`ats`, `naukri`, `instahyre`, `hirist`,
 *              `linkedin`), interactive Kernel login wizard viewer, AES-256-GCM 24h
 *              Session Vault cookie JSON import with admin password re-auth, testing,
 *              and revocation.
 *
 * @dependencies
 * - react, lucide-react, src/components/admin/page-header, src/components/ui/*
 *
 * @usedBy
 * - src/app/admin/(dashboard)/settings/browser-logins/page.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { KeyRound, RefreshCw, ShieldCheck, Trash2, Upload } from "lucide-react";
import { PageHeader } from "@/components/admin/page-header";
import { apiFetchJson, apiMutateJson } from "@/lib/http/api-client";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { cn } from "@/lib/cn";
import type { SiteConnectionView } from "@/server/jarvis/browser/site-login-service";

async function fetchSiteConnections(
  signal?: AbortSignal,
): Promise<SiteConnectionView[]> {
  const data = await apiFetchJson<{ connections: SiteConnectionView[] }>(
    "/api/admin/browser/logins",
    { signal },
  );
  return data.connections ?? [];
}

export function BrowserLoginsDashboard() {
  const [connections, setConnections] = useState<SiteConnectionView[]>([]);
  const [loading, setLoading] = useState(true);
  const [busySite, setBusySite] = useState<string | null>(null);
  const [vaultOpenSite, setVaultOpenSite] = useState<string | null>(null);
  const [reauthSite, setReauthSite] = useState<{
    site: string;
    action: "test" | "revoke";
  } | null>(null);
  const [cookiesJson, setCookiesJson] = useState("");
  const [adminPassword, setAdminPassword] = useState("");
  const [accountLabel, setAccountLabel] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  const reload = useCallback(async () => {
    setLoading(true);
    try {
      const next = await fetchSiteConnections();
      setConnections(next);
      setError(null);
    } catch (err) {
      setError(
        err instanceof Error ? err.message : "Failed to load site logins.",
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void fetchSiteConnections(controller.signal)
      .then((next) => {
        if (controller.signal.aborted) return;
        setConnections(next);
        setError(null);
        setLoading(false);
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setError(
          err instanceof Error ? err.message : "Failed to load site logins.",
        );
        setLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, []);

  async function postAction(
    site: string,
    payload: Record<string, unknown>,
  ): Promise<{
    ok?: boolean;
    detail?: string;
    result?: { detail?: string };
    connections?: SiteConnectionView[];
  } | null> {
    setBusySite(site);
    setError(null);
    setMessage(null);
    try {
      const json = await apiMutateJson<{
        ok?: boolean;
        detail?: string;
        result?: { detail?: string };
        connections?: SiteConnectionView[];
      }>(`/api/admin/browser/logins/${site}`, payload);
      if (json.connections) setConnections(json.connections);
      return json;
    } catch (err) {
      setError(err instanceof Error ? err.message : "Operation failed.");
      await reload().catch(() => {});
      return null;
    } finally {
      setBusySite(null);
    }
  }

  async function handleStartWizard(site: string) {
    const res = await postAction(site, { action: "start_wizard" });
    if (res?.ok) {
      setMessage(
        `Started live login viewer for ${site}. Sign in inside the frame, then click "I've signed in".`,
      );
    }
  }

  async function handleVerifyWizard(site: string) {
    const res = await postAction(site, { action: "verify_wizard" });
    if (res?.result?.detail) {
      setMessage(res.result.detail);
    } else if (res) {
      setMessage(`${site} login verified and saved to 24h Session Vault.`);
    }
  }

  async function handleImportVault(site: string) {
    const res = await postAction(site, {
      action: "import_vault",
      cookiesJson,
      adminPassword,
      ...(accountLabel.trim() ? { accountLabel: accountLabel.trim() } : {}),
    });
    if (res?.ok) {
      setVaultOpenSite(null);
      setCookiesJson("");
      setAdminPassword("");
      setAccountLabel("");
      setMessage(`Encrypted and sealed 24h Session Vault for ${site}.`);
    }
  }

  async function handleConfirmedAction() {
    if (!reauthSite) return;
    const { site, action } = reauthSite;
    const res = await postAction(site, { action, adminPassword });
    if (res) {
      setReauthSite(null);
      setAdminPassword("");
      setMessage(
        res.result?.detail ??
          (action === "revoke"
            ? `Revoked all vault entries for ${site}.`
            : `Connection check completed for ${site}.`),
      );
    }
  }

  return (
    <div className="space-y-6">
      <PageHeader
        eyebrow="Browser Automation"
        title="Portal Logins & 24h Session Vault"
        description="Interactive OTP login wizards and AES-256-GCM encrypted 24-hour cookie vaults for Naukri, Instahyre, Hirist.tech, and LinkedIn (assist-only)."
        actions={
          <div className="flex items-center gap-2">
            <Button
              asChild
              variant="outline"
              size="sm"
              className="font-mono text-xs"
            >
              <Link href="/admin/settings?tab=browser">Back to Keys</Link>
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              disabled={loading}
              onClick={() => void reload()}
              className="gap-1.5 font-mono text-xs"
            >
              <RefreshCw
                className={cn("size-3.5", loading && "animate-spin")}
                aria-hidden="true"
              />
              Refresh
            </Button>
          </div>
        }
      />

      {message && (
        <Card className="border-emerald/40 bg-emerald/10 p-3 font-mono text-xs text-emerald">
          {message}
        </Card>
      )}
      {error && (
        <Card className="border-crimson/40 bg-crimson/10 p-3 font-mono text-xs text-crimson">
          {error}
        </Card>
      )}

      <div className="grid grid-cols-1 gap-4">
        {connections.map((conn) => {
          const busy = busySite === conn.site;
          const badgeTone =
            conn.loginState === "verified"
              ? "border-emerald/40 bg-emerald/10 text-emerald"
              : conn.loginState === "expired" || conn.loginState === "blocked"
                ? "border-crimson/40 bg-crimson/10 text-crimson"
                : "border-line bg-cd-surface-2 text-mute";

          return (
            <Card
              key={conn.site}
              className="space-y-4 border-line bg-surface p-5"
            >
              <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="font-mono text-sm font-semibold text-ink">
                      {conn.label}
                    </h2>
                    <span
                      className={cn(
                        "rounded-sm border px-2 py-0.5 font-mono text-3xs uppercase",
                        badgeTone,
                      )}
                    >
                      {conn.loginState}
                    </span>
                    {conn.assistOnly && (
                      <span className="rounded-sm border border-line bg-cd-surface-2 px-2 py-0.5 font-mono text-3xs text-ink uppercase">
                        assist-only
                      </span>
                    )}
                    {conn.requiresIndianIpHint && (
                      <span className="rounded-sm border border-line bg-bg px-2 py-0.5 font-mono text-3xs text-mute">
                        Indian-IP fallback recommended
                      </span>
                    )}
                  </div>
                  <p className="mt-1 font-mono text-2xs text-mute">
                    Auth mode: {conn.authMode}
                    {conn.expiresAt
                      ? ` · Expires ${new Date(conn.expiresAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" })} IST`
                      : ""}
                    {conn.lastError ? ` · Note: ${conn.lastError}` : ""}
                  </p>
                </div>

                {conn.site !== "ats" && (
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleStartWizard(conn.site)}
                      className="gap-1.5 font-mono text-xs"
                    >
                      <KeyRound className="size-3.5" aria-hidden="true" />
                      {conn.wizardActive
                        ? "Restart Login"
                        : "Interactive Login"}
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        setVaultOpenSite(
                          vaultOpenSite === conn.site ? null : conn.site,
                        );
                        setReauthSite(null);
                      }}
                      className="gap-1.5 font-mono text-xs"
                    >
                      <Upload className="size-3.5" aria-hidden="true" />
                      Import Cookies (24h Vault)
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        setReauthSite({ site: conn.site, action: "test" });
                        setVaultOpenSite(null);
                      }}
                      className="gap-1.5 font-mono text-xs"
                    >
                      <ShieldCheck className="size-3.5" aria-hidden="true" />
                      Test
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      disabled={busy}
                      onClick={() => {
                        setReauthSite({ site: conn.site, action: "revoke" });
                        setVaultOpenSite(null);
                      }}
                      className="gap-1.5 font-mono text-xs text-crimson"
                    >
                      <Trash2 className="size-3.5" aria-hidden="true" />
                      Revoke
                    </Button>
                  </div>
                )}
              </div>

              {conn.wizardActive && (
                <div className="space-y-3 rounded-lg border border-line bg-bg p-3">
                  <div className="flex items-center justify-between">
                    <span className="font-mono text-xs text-ink">
                      Complete sign-in + OTP inside the secure viewer, then
                      click verify:
                    </span>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy}
                      onClick={() => void handleVerifyWizard(conn.site)}
                      className="font-mono text-xs"
                    >
                      I&apos;ve signed in — Verify &amp; Seal
                    </Button>
                  </div>
                  {conn.wizardLiveUrl && (
                    <iframe
                      title={`${conn.label} Interactive Login`}
                      src={conn.wizardLiveUrl}
                      sandbox="allow-scripts allow-same-origin"
                      className="h-96 w-full rounded-sm border border-line bg-cd-bg"
                    />
                  )}
                </div>
              )}

              {vaultOpenSite === conn.site && (
                <div className="space-y-3 rounded-lg border border-line bg-bg p-4">
                  <p className="font-mono text-xs text-ink">
                    Paste exported JSON cookies array (domain-filtered, max 64
                    KB, encrypted AES-256-GCM for max 24h):
                  </p>
                  <textarea
                    value={cookiesJson}
                    onChange={(e) => setCookiesJson(e.target.value)}
                    rows={4}
                    placeholder='[{"name":"session","value":"...","domain":".naukri.com"}]'
                    className="w-full rounded-md border border-line bg-surface p-2.5 font-mono text-xs text-ink"
                  />
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                    <Input
                      type="text"
                      value={accountLabel}
                      onChange={(e) => setAccountLabel(e.target.value)}
                      placeholder="Optional account label (e.g. primary)"
                      className="font-mono text-xs"
                    />
                    <Input
                      type="password"
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="Confirm admin password to encrypt vault"
                      className="font-mono text-xs"
                    />
                  </div>
                  <div className="flex justify-end gap-2">
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => setVaultOpenSite(null)}
                    >
                      Cancel
                    </Button>
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !cookiesJson.trim() || !adminPassword}
                      onClick={() => void handleImportVault(conn.site)}
                    >
                      Encrypt &amp; Save 24h Vault
                    </Button>
                  </div>
                </div>
              )}

              {reauthSite?.site === conn.site && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line bg-bg p-3">
                  <span className="font-mono text-xs text-ink">
                    Confirm admin password to {reauthSite.action} {conn.site}:
                  </span>
                  <div className="flex items-center gap-2">
                    <Input
                      type="password"
                      value={adminPassword}
                      onChange={(e) => setAdminPassword(e.target.value)}
                      placeholder="Admin password"
                      className="w-48 font-mono text-xs"
                    />
                    <Button
                      type="button"
                      size="sm"
                      disabled={busy || !adminPassword}
                      onClick={() => void handleConfirmedAction()}
                    >
                      Confirm
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      size="sm"
                      onClick={() => {
                        setReauthSite(null);
                        setAdminPassword("");
                      }}
                    >
                      Cancel
                    </Button>
                  </div>
                </div>
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
