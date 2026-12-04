"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface BrowserlessStatus {
  status: {
    configured: boolean;
    token: { source: string; lastFour: string | null };
    proxy: { source: string; lastFour: string | null };
  };
  region: "sfo" | "lon" | "ams";
  sessionMinutes: number;
  monthlyUnitCap: number;
}

export function BrowserlessCard() {
  const [status, setStatus] = useState<BrowserlessStatus | null>(null);
  const [token, setToken] = useState("");
  const [proxy, setProxy] = useState("");
  const [region, setRegion] = useState<"sfo" | "lon" | "ams">("lon");
  const [sessionMinutes, setSessionMinutes] = useState(10);
  const [monthlyUnitCap, setMonthlyUnitCap] = useState(15000);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  async function reload() {
    const res = await fetch("/api/admin/settings/browserless");
    if (!res.ok) return;
    const json = (await res.json()) as BrowserlessStatus;
    setStatus(json);
    setRegion(json.region);
    setSessionMinutes(json.sessionMinutes);
    setMonthlyUnitCap(json.monthlyUnitCap);
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- admin data hydration
    void reload();
  }, []);

  async function save() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/admin/settings/browserless", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "save",
          token: token.trim() || undefined,
          proxy: proxy.trim() || undefined,
          region,
          sessionMinutes,
          monthlyUnitCap,
        }),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) throw new Error(json?.error || "Save failed.");
      setToken("");
      setProxy("");
      setStatus(json);
      setMessage(
        "Browserless settings saved. The full token stays on the server.",
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : "Save failed.");
    } finally {
      setBusy(false);
    }
  }

  async function testConnection() {
    setBusy(true);
    setError(null);
    setMessage(null);
    try {
      const res = await fetch("/api/admin/settings/browserless", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          action: "test",
          token: token.trim() || undefined,
          region,
        }),
      });
      const json = (await res.json().catch(() => null)) as {
        detail?: string;
        error?: string;
      } | null;
      if (!res.ok)
        throw new Error(json?.detail || json?.error || "Test failed.");
      setMessage(json?.detail || "Connected.");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Test failed.");
    } finally {
      setBusy(false);
    }
  }

  const tokenHint = status?.status.token.lastFour
    ? `${status.status.token.source} · •••• ${status.status.token.lastFour}`
    : "Not configured";

  return (
    <Card className="border-line p-4 space-y-3">
      <div>
        <h3 className="font-display text-sm font-bold uppercase tracking-wider text-ink">
          Browserless
        </h3>
        <p className="text-[11px] font-mono text-mute">
          Token {tokenHint}. This key is not counted with the AI providers.
        </p>
      </div>
      <Input
        type="password"
        autoComplete="off"
        placeholder="Browserless token"
        value={token}
        onChange={(event) => setToken(event.target.value)}
        className="font-mono text-xs"
      />
      <Input
        type="password"
        autoComplete="off"
        placeholder="Optional http(s) proxy"
        value={proxy}
        onChange={(event) => setProxy(event.target.value)}
        className="font-mono text-xs"
      />
      <div className="grid gap-2 sm:grid-cols-3">
        <label className="text-[11px] font-mono text-mute">
          Region
          <select
            value={region}
            onChange={(event) =>
              setRegion(event.target.value as "sfo" | "lon" | "ams")
            }
            className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-2 text-xs text-ink"
          >
            <option value="lon">London</option>
            <option value="ams">Amsterdam</option>
            <option value="sfo">San Francisco</option>
          </select>
        </label>
        <label className="text-[11px] font-mono text-mute">
          Session minutes
          <Input
            type="number"
            min={2}
            max={60}
            value={sessionMinutes}
            onChange={(event) => setSessionMinutes(Number(event.target.value))}
            className="mt-1 font-mono text-xs"
          />
        </label>
        <label className="text-[11px] font-mono text-mute">
          Monthly units
          <Input
            type="number"
            min={100}
            value={monthlyUnitCap}
            onChange={(event) => setMonthlyUnitCap(Number(event.target.value))}
            className="mt-1 font-mono text-xs"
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
          disabled={busy}
          onClick={() => void save()}
        >
          Save
        </Button>
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => void testConnection()}
        >
          Test
        </Button>
      </div>
    </Card>
  );
}
