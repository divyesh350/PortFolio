/**
 * @file runner-token-card.tsx
 * @description MacBook Local Stagehand Job Runner token panel mounted under Integrations
 *              on /admin/settings. Displays masked status, 1-click token generation,
 *              copyable CLI launch snippet, and token revocation.
 *
 * @responsibilities
 * - Fetch masked runner token status from GET /api/admin/settings/runner-token.
 * - Mint encrypted `jvr_...` token with POST and display plaintext ONCE with copy helper.
 * - Revoke stored DB token cleanly with DELETE.
 *
 * @dependencies
 * - react: useEffect, useState
 *
 * @usedBy
 * - src/components/admin/settings/settings-dashboard.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

"use client";

import React, { useEffect, useState } from "react";

interface RunnerTokenStatus {
  source: "database" | "env" | "missing";
  lastFour: string | null;
  updatedAt: string | null;
}

export function RunnerTokenCard() {
  const [status, setStatus] = useState<RunnerTokenStatus>({
    source: "missing",
    lastFour: null,
    updatedAt: null,
  });
  const [freshToken, setFreshToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [copied, setCopied] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    fetch("/api/admin/settings/runner-token")
      .then((r) => (r.ok ? r.json() : null))
      .then((data) => {
        if (data?.status) setStatus(data.status);
      })
      .catch(() => {});
  }, []);

  async function handleGenerate() {
    setBusy(true);
    setError(null);
    setCopied(false);
    try {
      const res = await fetch("/api/admin/settings/runner-token", {
        method: "POST",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Token generation failed.");
      setFreshToken(json.token ?? null);
      if (json.status) setStatus(json.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed generating token.");
    } finally {
      setBusy(false);
    }
  }

  async function handleRevoke() {
    setBusy(true);
    setError(null);
    setFreshToken(null);
    try {
      const res = await fetch("/api/admin/settings/runner-token", {
        method: "DELETE",
      });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || "Revoke failed.");
      if (json.status) setStatus(json.status);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Failed revoking token.");
    } finally {
      setBusy(false);
    }
  }

  const cliSnippet = freshToken
    ? `PORTFOLIO_APP_URL="${typeof window !== "undefined" ? window.location.origin : "https://your-site.vercel.app"}" JOB_RUNNER_TOKEN="${freshToken}" pnpm jarvis:apply`
    : null;

  return (
    <div className="rounded-xl border border-line bg-surface/40 p-5 space-y-4">
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between border-b border-line pb-3">
        <div>
          <h3 className="font-display text-base font-bold uppercase text-ink">
            MacBook Local Stagehand Job Runner
          </h3>
          <p className="text-xs font-mono text-mute">
            Authenticates <code className="text-gold">pnpm jarvis:apply</code>{" "}
            on your local MacBook against approved career-page applications
            without ever bundling Playwright into Vercel.
          </p>
        </div>
        <span
          className={`self-start rounded-full border px-2.5 py-0.5 font-mono text-[10px] uppercase ${
            status.source !== "missing"
              ? "border-emerald-500/40 bg-emerald-500/15 text-emerald-300"
              : "border-line bg-bg text-mute"
          }`}
        >
          {status.source !== "missing"
            ? `${status.source} (•••• ${status.lastFour})`
            : "Not configured"}
        </span>
      </div>

      {error && (
        <p className="rounded border border-red/40 bg-red/10 px-3 py-2 font-mono text-xs text-red">
          {error}
        </p>
      )}

      {cliSnippet && (
        <div className="rounded-lg border border-gold/40 bg-gold/10 p-3.5 space-y-2">
          <div className="flex items-center justify-between">
            <span className="font-mono text-[10px] uppercase tracking-wider text-gold font-bold">
              Copy Token Now (shown once)
            </span>
            <button
              type="button"
              onClick={() => {
                void navigator.clipboard.writeText(cliSnippet);
                setCopied(true);
              }}
              className="rounded border border-gold/50 bg-bg px-2.5 py-1 font-mono text-[10px] text-gold hover:bg-gold/15"
            >
              {copied ? "Copied CLI!" : "Copy Run Command"}
            </button>
          </div>
          <pre className="overflow-x-auto rounded bg-bg p-2.5 font-mono text-[11px] text-ink">
            {cliSnippet}
          </pre>
        </div>
      )}

      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleGenerate()}
          className="rounded-lg bg-gold px-4 py-2 font-mono text-xs font-bold uppercase text-bg hover:opacity-90 disabled:opacity-50"
        >
          {busy
            ? "Working..."
            : status.source !== "missing"
              ? "Rotate Runner Token"
              : "Generate Runner Token"}
        </button>
        {status.source === "database" && (
          <button
            type="button"
            disabled={busy}
            onClick={() => void handleRevoke()}
            className="rounded-lg border border-red/40 bg-red/10 px-3.5 py-2 font-mono text-xs text-red hover:bg-red/20 disabled:opacity-50"
          >
            Revoke DB Token
          </button>
        )}
      </div>
    </div>
  );
}
