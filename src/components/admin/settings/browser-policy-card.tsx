"use client";

import { useEffect, useState } from "react";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";

interface SiteRow {
  site: "ats" | "naukri" | "linkedin";
  mode: "off" | "assist" | "auto_with_review";
  dailyCap: number;
  provider: "browserless" | "local";
  profileName: string | null;
  riskAckAt: string | null;
  autoPausedAt: string | null;
  autoPauseReason: string | null;
}

const LABELS: Record<SiteRow["site"], string> = {
  ats: "Company career pages",
  naukri: "Naukri",
  linkedin: "LinkedIn",
};

export function BrowserPolicyCard() {
  const [sites, setSites] = useState<SiteRow[]>([]);
  const [ack, setAck] = useState<Record<string, boolean>>({});
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reload() {
    const res = await fetch("/api/admin/settings/browser-sites");
    if (!res.ok) return;
    const json = (await res.json()) as { sites: SiteRow[] };
    setSites(json.sites);
    setAck(
      Object.fromEntries(
        json.sites.map((site) => [site.site, Boolean(site.riskAckAt)]),
      ),
    );
  }

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect -- admin data hydration
    void reload();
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

  return (
    <section className="space-y-4" aria-labelledby="browser-policy-heading">
      <div className="border-b border-line pb-2">
        <h2
          id="browser-policy-heading"
          className="font-display text-lg font-bold uppercase tracking-wider text-ink"
        >
          Browser sites
        </h2>
        <p className="text-xs font-mono text-mute">
          Every site starts off. Naukri and LinkedIn need the risk note before
          they can run. LinkedIn stays assist-only.
        </p>
      </div>
      {message ? (
        <p className="text-xs font-mono text-gold">{message}</p>
      ) : null}
      {error ? <p className="text-xs font-mono text-red">{error}</p> : null}
      <div className="grid gap-3">
        {sites.map((row) => (
          <Card key={row.site} className="border-line p-4 space-y-3">
            <div className="flex items-center justify-between gap-2">
              <h3 className="text-sm font-semibold text-ink">
                {LABELS[row.site]}
              </h3>
              {row.autoPausedAt ? (
                <button
                  type="button"
                  className="text-[11px] font-mono text-red"
                  onClick={() => void clearPause(row.site)}
                >
                  {row.autoPauseReason || "Paused"} · reset
                </button>
              ) : null}
            </div>
            <div className="grid gap-2 sm:grid-cols-3">
              <label className="text-[11px] font-mono text-mute">
                Mode
                <select
                  value={row.mode}
                  onChange={(event) =>
                    update(row.site, {
                      mode: event.target.value as SiteRow["mode"],
                    })
                  }
                  className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-2 text-xs text-ink"
                >
                  <option value="off">Off</option>
                  <option value="assist">Assist</option>
                  {row.site === "linkedin" ? null : (
                    <option value="auto_with_review">Auto with review</option>
                  )}
                </select>
              </label>
              <label className="text-[11px] font-mono text-mute">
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
              <label className="text-[11px] font-mono text-mute">
                Provider
                <select
                  value={row.provider}
                  onChange={(event) =>
                    update(row.site, {
                      provider: event.target.value as SiteRow["provider"],
                    })
                  }
                  className="mt-1 w-full rounded-md border border-line bg-bg px-2 py-2 text-xs text-ink"
                >
                  <option value="browserless">Browserless</option>
                  <option value="local">VM Chromium</option>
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
                  I understand {LABELS[row.site]} can block automated use.
                  JARVIS will stop and hand the page to me. It will not solve
                  CAPTCHA or OTP.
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
