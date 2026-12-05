/**
 * @file browser-provider-key-card.tsx
 * @description Shared Settings UI card for saving, testing, and clearing encrypted
 *              cloud browser provider credentials (Kernel and Anchor Browser).
 *
 * @responsibilities
 * - Load provider key configuration status via `apiFetchJson`.
 * - Save, probe (`action: "test"`), or clear credentials via `apiMutateJson`.
 * - Display only masked `lastFour` and source badges (never plaintext tokens).
 *
 * @dependencies
 * - react, src/components/ui/{button,card,input}, src/lib/http/api-client
 *
 * @usedBy
 * - src/components/admin/settings/kernel-card.tsx
 * - src/components/admin/settings/anchor-card.tsx
 *
 * @author Divyesh
 * @created 2026-12-04
 */

"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiFetchJson, apiMutateJson } from "@/lib/http/api-client";

export interface ProviderKeyStatusView {
  configured: boolean;
  source: string;
  lastFour: string | null;
  updatedAt: string | null;
}

interface BrowserProviderKeyCardProps {
  endpoint: string;
  title: string;
  subtitle: string;
  placeholder: string;
  probeSuccessMessage: string;
}

export function BrowserProviderKeyCard({
  endpoint,
  title,
  subtitle,
  placeholder,
  probeSuccessMessage,
}: BrowserProviderKeyCardProps) {
  const [status, setStatus] = useState<ProviderKeyStatusView | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetchJson<{ status: ProviderKeyStatusView }>(endpoint, {
      signal: controller.signal,
    })
      .then((json) => {
        if (!controller.signal.aborted) {
          setStatus(json.status);
        }
      })
      .catch(() => {
        /* keep the unconfigured card if the status request fails */
      });
    return () => controller.abort();
  }, [endpoint]);

  async function handleSave() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const json = await apiMutateJson<{ status?: ProviderKeyStatusView }>(
        endpoint,
        { action: "save", apiKey },
      );
      if (json.status) setStatus(json.status);
      setApiKey("");
      setMessage("Saved encrypted API key cleanly.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleTest() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const json = await apiMutateJson<{ ok?: boolean; detail?: string }>(
        endpoint,
        { action: "test" },
      );
      if (!json.ok) {
        throw new Error(json.detail || "Connection test failed.");
      }
      setMessage(json.detail || probeSuccessMessage);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test failed.");
    } finally {
      setBusy(false);
    }
  }

  async function handleClear() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const json = await apiMutateJson<{ status?: ProviderKeyStatusView }>(
        endpoint,
        undefined,
        "DELETE",
      );
      if (json.status) setStatus(json.status);
      setMessage("Cleared database API key.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Clear failed.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <Card className="space-y-4 border-line bg-surface p-5">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-mono text-sm font-semibold text-ink">{title}</h3>
          <p className="font-mono text-2xs text-mute">{subtitle}</p>
        </div>
        <span className="rounded-sm border border-cd-line bg-cd-surface-2 px-2 py-0.5 font-mono text-3xs text-cd-text uppercase">
          {status?.configured
            ? `Configured · ••••${status.lastFour ?? ""} (${status.source})`
            : "Not configured"}
        </span>
      </div>

      <div className="flex flex-col gap-2 sm:flex-row">
        <Input
          type="password"
          value={apiKey}
          onChange={(e) => setApiKey(e.target.value)}
          placeholder={placeholder}
          autoComplete="off"
        />
        <div className="flex shrink-0 gap-2">
          <Button
            type="button"
            variant="primary"
            disabled={busy || apiKey.trim().length < 6}
            onClick={() => void handleSave()}
          >
            Save
          </Button>
          <Button
            type="button"
            variant="outline"
            disabled={busy || !status?.configured}
            onClick={() => void handleTest()}
          >
            Test
          </Button>
          <Button
            type="button"
            variant="ghost"
            disabled={busy || status?.source !== "database"}
            onClick={() => void handleClear()}
          >
            Clear
          </Button>
        </div>
      </div>

      {message && <p className="font-mono text-xs text-ink">{message}</p>}
      {error && <p className="font-mono text-xs text-crimson">{error}</p>}
    </Card>
  );
}
