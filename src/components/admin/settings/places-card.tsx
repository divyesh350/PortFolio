"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface PlacesStatus {
  key: { source: string; lastFour: string | null };
  placesAuthMode: "api_key" | "oauth" | "auto";
  googleCloudProjectId: string | null;
}

export function PlacesCard() {
  const [status, setStatus] = useState<PlacesStatus | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [mode, setMode] = useState<"api_key" | "oauth" | "auto">("api_key");
  const [projectId, setProjectId] = useState("");
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function reload() {
    const res = await fetch("/api/admin/settings/places");
    if (!res.ok) return;
    const json = (await res.json()) as PlacesStatus;
    setStatus(json);
    setMode(json.placesAuthMode);
    setProjectId(json.googleCloudProjectId || "");
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- admin data hydration
    void reload();
  }, []);

  async function saveKey() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings/places", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action: "save_key", apiKey }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Save failed.");
      setApiKey("");
      setStatus(json);
      setMessage("Places key saved. Only the last four characters are shown.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  async function saveMode() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings/places", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "set_mode",
          placesAuthMode: mode,
          googleCloudProjectId: projectId.trim() || undefined,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Could not save mode.");
      setStatus(json);
      setMessage("Places auth mode saved.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not save mode.");
    } finally {
      setBusy(false);
    }
  }

  async function testKey() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/settings/places", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          apiKey: apiKey.trim() || undefined,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        detail?: string;
        error?: string;
      } | null;
      if (!res.ok)
        throw new Error(json?.detail || json?.error || "Test failed.");
      setMessage(json?.detail || "Places accepted the key.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test failed.");
    } finally {
      setBusy(false);
    }
  }

  const hint = status?.key.lastFour
    ? `${status.key.source} · •••• ${status.key.lastFour}`
    : "Not configured";

  return (
    <Card className="border-line p-4 space-y-3">
      <div>
        <h3 className="font-display text-sm font-bold uppercase tracking-wider text-ink">
          Google Places
        </h3>
        <p className="text-[11px] font-mono text-mute">
          API key {hint}. Default mode is the key. OAuth needs a Cloud project
          id.
        </p>
      </div>
      <Input
        type="password"
        autoComplete="off"
        placeholder="Places API key"
        value={apiKey}
        onChange={(event) => setApiKey(event.target.value)}
        className="font-mono text-xs"
      />
      <div className="grid gap-2 sm:grid-cols-2">
        <label className="text-[11px] font-mono text-mute">
          Auth mode
          <select
            value={mode}
            onChange={(event) =>
              setMode(event.target.value as "api_key" | "oauth" | "auto")
            }
            className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-2 text-xs text-ink"
          >
            <option value="api_key">API key</option>
            <option value="oauth">Google sign-in</option>
            <option value="auto">Key, then sign-in</option>
          </select>
        </label>
        <label className="text-[11px] font-mono text-mute">
          Cloud project id
          <Input
            value={projectId}
            onChange={(event) => setProjectId(event.target.value)}
            className="mt-1 font-mono text-xs"
            placeholder="For OAuth"
          />
        </label>
      </div>
      {message ? (
        <p className="text-xs font-mono text-gold">{message}</p>
      ) : null}
      {error ? <p className="text-xs font-mono text-red">{error}</p> : null}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          disabled={busy || apiKey.trim().length < 8}
          onClick={() => void saveKey()}
        >
          Save key
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void saveMode()}
        >
          Save mode
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void testKey()}
        >
          Test
        </Button>
        <a
          href="/api/admin/settings/google/connect?includePlaces=1"
          className="inline-flex items-center rounded-md border border-line px-3 py-1 text-xs font-mono text-ink"
        >
          Reconnect Google for Places
        </a>
      </div>
    </Card>
  );
}
