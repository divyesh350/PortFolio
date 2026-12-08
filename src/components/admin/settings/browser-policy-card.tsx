"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { useAssistantName } from "@/context/assistant-name-context";
import { apiFetchJson } from "@/lib/http/api-client";

interface SiteRow {
  site: "ats" | "naukri" | "instahyre" | "hirist" | "linkedin";
  mode: "off" | "assist" | "auto_with_review";
  dailyCap: number;
  provider: "smart" | "kernel" | "anchor" | "browserless" | "local";
  profileName: string | null;
  riskAckAt: string | null;
  autoPausedAt: string | null;
  autoPauseReason: string | null;
}

const LABELS: Record<SiteRow["site"], string> = {
  ats: "Company career pages",
  naukri: "Naukri",
  instahyre: "Instahyre",
  hirist: "Hirist.tech",
  linkedin: "LinkedIn (assist-only)",
};

export function BrowserPolicyCard() {
  const { assistantName } = useAssistantName();
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [strategy, setStrategy] = useState("smart");
  const [ack, setAck] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void Promise.all([
      apiFetchJson<{ sites: SiteRow[] }>("/api/admin/settings/browser-sites", {
        signal: controller.signal,
      }).catch(() => null),
      apiFetchJson<{ strategy?: string }>("/api/admin/browser/providers", {
        signal: controller.signal,
      }).catch(() => null),
    ]).then(([sitesData, providersData]) => {
      if (controller.signal.aborted) return;
      if (sitesData) {
        setSites(sitesData.sites);
        setAck(
          Object.fromEntries(
            sitesData.sites.map((site) => [site.site, Boolean(site.riskAckAt)]),
          ),
        );
      }
      if (providersData?.strategy) {
        setStrategy(providersData.strategy);
      }
    });
    return () => controller.abort();
  }, []);

  function update(site: string, patch: Partial<SiteRow>) {
    setSites((current) =>
      current.map((row) => (row.site === site ? { ...row, ...patch } : row)),
    );
  }

  async function save(row: SiteRow) {
    setError(null);
    setMessage(null);
    const res = await fetch("/api/admin/settings/browser-sites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        action: "save",
        site: row.site,
        mode: row.mode,
        dailyCap: row.dailyCap,
        provider: row.provider,
        profileName: row.profileName || undefined,
        riskAcknowledged: ack[row.site] === true,
      }),
    });
    const json = await res.json().catch(() => null);
    if (!res.ok) {
      setError(json?.error || "Could not save.");
      return;
    }
    setSites(json.sites);
    setMessage(`${LABELS[row.site]} saved.`);
  }

  async function clearPause(site: SiteRow["site"]) {
    const res = await fetch("/api/admin/settings/browser-sites", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ action: "clear_pause", site }),
    });
    if (res.ok) {
      const json = (await res.json()) as { sites: SiteRow[] };
      setSites(json.sites);
    }
  }

  async function saveStrategy(nextStrategy: string) {
    setStrategy(nextStrategy);
    setError(null);
    setMessage(null);
    const res = await fetch("/api/admin/browser/providers", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ strategy: nextStrategy }),
    });
    if (!res.ok) {
      setError("Failed to update browser routing strategy.");
      return;
    }
    setMessage(`Browser routing strategy saved (${nextStrategy}).`);
  }

  return (
    <section className="space-y-4" aria-labelledby="browser-policy-heading">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-2">
        <div>
          <h2
            id="browser-policy-heading"
            className="font-display text-lg font-bold tracking-wider text-ink uppercase"
          >
            Browser sites &amp; routing
          </h2>
          <p className="font-mono text-xs text-mute">
            Smart router selects Kernel remote_exec or CDP fallbacks. LinkedIn
            stays assist-only.
          </p>
        </div>
        <Link
          href="/admin/settings/browser-logins"
          className="rounded-md border border-line bg-surface px-3 py-1.5 font-mono text-xs text-ink hover:border-line-strong"
        >
          Manage Logins &amp; Vault →
        </Link>
      </div>
      <Card className="flex flex-wrap items-center justify-between gap-3 border-line p-4">
        <div>
          <p className="font-mono text-xs font-semibold text-ink">
            Default Provider Routing Strategy
          </p>
          <p className="font-mono text-2xs text-mute">
            Smart mode balances 85% monthly budget caps, 15m breakers, site
            affinity, and remote_exec fit.
          </p>
        </div>
        <select
          aria-label="Browser provider routing strategy"
          value={strategy}
          onChange={(e) => void saveStrategy(e.target.value)}
          className="rounded-md border border-line bg-bg px-3 py-1.5 font-mono text-xs text-ink"
        >
          <option value="smart">Smart (Default)</option>
          <option value="kernel_first">Kernel First</option>
          <option value="anchor_first">Anchor First</option>
          <option value="browserless_first">Browserless First</option>
          <option value="local_only">Local / Indian-IP Worker Only</option>
        </select>
      </Card>
      {message ? <p className="font-mono text-xs text-ink">{message}</p> : null}
      {error ? <p className="font-mono text-xs text-red">{error}</p> : null}
      <div className="grid gap-3">
        {sites.map((row) => (
          <Card key={row.site} className="space-y-3 border-line p-4">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">
                {LABELS[row.site]}
              </h3>
              {row.autoPausedAt ? (
                <button
                  type="button"
                  className="font-mono text-2xs text-red"
                  onClick={() => void clearPause(row.site)}
                >
                  {row.autoPauseReason || "Paused"} · reset
                </button>
              ) : null}
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="font-mono text-2xs text-mute">
                Mode
                <select
                  value={row.mode}
                  onChange={(event) =>
                    update(row.site, {
                      mode: event.target.value as SiteRow["mode"],
                    })
                  }
                  className="mt-1 w-full rounded-md border border-line bg-bg p-2 text-xs text-ink"
                >
                  <option value="off">Off</option>
                  <option value="assist">Assist</option>
                  {row.site === "linkedin" ? null : (
                    <option value="auto_with_review">Auto with review</option>
                  )}
                </select>
              </label>
              <label className="font-mono text-2xs text-mute">
                Daily cap
                <Input
                  type="number"
                  min={1}
                  max={50}
                  value={row.dailyCap}
                  onChange={(event) =>
                    update(row.site, { dailyCap: Number(event.target.value) })
                  }
                  className="mt-1 font-mono text-xs"
                />
              </label>
              <label className="font-mono text-2xs text-mute">
                Provider
                <select
                  value={row.provider}
                  onChange={(event) =>
                    update(row.site, {
                      provider: event.target.value as SiteRow["provider"],
                    })
                  }
                  className="mt-1 w-full rounded-md border border-line bg-bg p-2 text-xs text-ink"
                >
                  <option value="smart">Smart (Auto)</option>
                  <option value="kernel">Kernel</option>
                  <option value="anchor">Anchor</option>
                  <option value="browserless">Browserless</option>
                  <option value="local">Local / Indian-IP Worker</option>
                </select>
              </label>
            </div>
            <Input
              value={row.profileName || ""}
              placeholder="Saved login profile name"
              onChange={(event) =>
                update(row.site, { profileName: event.target.value })
              }
              className="font-mono text-xs"
            />
            {row.site === "ats" ? null : (
              <label className="flex items-start gap-2 text-xs text-ink-soft">
                <input
                  type="checkbox"
                  checked={ack[row.site] === true}
                  onChange={(event) =>
                    setAck((current) => ({
                      ...current,
                      [row.site]: event.target.checked,
                    }))
                  }
                />
                <span>
                  I understand {LABELS[row.site]} can block automated use.{" "}
                  {assistantName} will stop and hand the page to me. It will not
                  solve CAPTCHA or OTP.
                </span>
              </label>
            )}
            <Button type="button" size="sm" onClick={() => void save(row)}>
              Save {LABELS[row.site]}
            </Button>
          </Card>
        ))}
      </div>
    </section>
  );
}
