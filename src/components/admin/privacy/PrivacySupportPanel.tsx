"use client";

import { useCallback, useEffect, useState } from "react";

interface GrantState {
  active: boolean;
  id?: string;
  scope?: string;
  expiresAt?: string;
}

interface AccessEntry {
  id: string;
  actor: string;
  action: string;
  grantId: string;
  createdAt: string;
}

type PrivacySnapshot =
  | { ok: true; grant: GrantState; entries: AccessEntry[] }
  | { ok: false; message: string };

async function fetchPrivacySnapshot(): Promise<PrivacySnapshot> {
  try {
    const [grantRes, logRes] = await Promise.all([
      fetch("/api/app/privacy/grants/active", { cache: "no-store" }),
      fetch("/api/app/privacy/access-log", { cache: "no-store" }),
    ]);

    let grant: GrantState = { active: false };
    if (grantRes.ok) {
      grant = (await grantRes.json()) as GrantState;
    }

    let entries: AccessEntry[] = [];
    if (logRes.ok) {
      const data = (await logRes.json()) as { entries?: AccessEntry[] };
      entries = data.entries ?? [];
    }

    return { ok: true, grant, entries };
  } catch {
    return { ok: false, message: "Could not load privacy settings." };
  }
}

function applySnapshot(
  snapshot: PrivacySnapshot,
  setGrant: (g: GrantState) => void,
  setEntries: (e: AccessEntry[]) => void,
  setError: (e: string | null) => void,
) {
  if (!snapshot.ok) {
    setError(snapshot.message);
    return;
  }
  setError(null);
  setGrant(snapshot.grant);
  setEntries(snapshot.entries);
}

export function PrivacySupportPanel() {
  const [grant, setGrant] = useState<GrantState>({ active: false });
  const [entries, setEntries] = useState<AccessEntry[]>([]);
  const [hours, setHours] = useState(4);
  const [scope, setScope] = useState("diagnostics");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const refresh = useCallback(async () => {
    const snapshot = await fetchPrivacySnapshot();
    applySnapshot(snapshot, setGrant, setEntries, setError);
  }, []);

  useEffect(() => {
    let cancelled = false;

    void (async () => {
      const snapshot = await fetchPrivacySnapshot();
      if (cancelled) return;
      applySnapshot(snapshot, setGrant, setEntries, setError);
    })();

    return () => {
      cancelled = true;
    };
  }, []);

  async function createGrant() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/app/privacy/grants", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ scope, hours }),
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(body.error ?? "Grant request failed");
      }
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "Grant request failed");
    } finally {
      setBusy(false);
    }
  }

  async function revokeGrant() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch("/api/app/privacy/grants/active", {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Revoke failed");
      await refresh();
    } catch {
      setError("Could not revoke grant.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6">
      <section className="space-y-3 rounded-sm border border-cd-line bg-cd-surface p-4">
        <h2 className="font-display text-sm font-bold tracking-wider text-cd-text uppercase">
          Founder support diagnostics
        </h2>
        <p className="text-xs/relaxed text-cd-muted">
          Allow time-bounded, consent-based HQ access (redacted telemetry only).
          No chat text, keys, mail bodies, or browser screenshots are shared.
        </p>
        {!grant.active ? (
          <div className="flex flex-col gap-3 sm:flex-row sm:items-end">
            <label className="flex flex-col gap-1 text-3xs text-cd-muted uppercase">
              Scope
              <select
                className="rounded-sm border border-cd-line bg-cd-bg p-2 text-xs text-cd-text"
                value={scope}
                onChange={(e) => setScope(e.target.value)}
              >
                <option value="diagnostics">Diagnostics</option>
                <option value="diagnostics+traces">Diagnostics + traces</option>
              </select>
            </label>
            <label className="flex flex-col gap-1 text-3xs text-cd-muted uppercase">
              Hours (1–24)
              <input
                type="number"
                min={1}
                max={24}
                className="w-24 rounded-sm border border-cd-line bg-cd-bg p-2 text-xs text-cd-text"
                value={hours}
                onChange={(e) => setHours(Number(e.target.value))}
              />
            </label>
            <button
              type="button"
              disabled={busy}
              onClick={() => void createGrant()}
              className="rounded-sm border border-cd-text bg-cd-text px-4 py-2 text-3xs font-semibold tracking-wider text-cd-bg uppercase disabled:opacity-50"
            >
              Allow founder support diagnostics
            </button>
          </div>
        ) : (
          <div className="space-y-2 text-xs text-cd-text">
            <p>
              Active grant{" "}
              <span className="font-mono text-cd-muted">{grant.id}</span> (
              {grant.scope}) until{" "}
              {grant.expiresAt
                ? new Date(grant.expiresAt).toLocaleString()
                : "—"}
            </p>
            <button
              type="button"
              disabled={busy}
              onClick={() => void revokeGrant()}
              className="rounded-sm border border-cd-line px-3 py-1.5 text-3xs tracking-wider text-cd-muted uppercase hover:border-cd-text hover:text-cd-text"
            >
              Revoke now
            </button>
          </div>
        )}
      </section>

      <section className="space-y-2 rounded-sm border border-cd-line bg-cd-surface p-4">
        <h2 className="font-display text-sm font-bold tracking-wider text-cd-text uppercase">
          Support access log
        </h2>
        {entries.length === 0 ? (
          <p className="text-xs text-cd-muted">No owner reads logged yet.</p>
        ) : (
          <ul className="divide-y divide-cd-line text-xs text-cd-text">
            {entries.map((entry) => (
              <li key={entry.id} className="flex justify-between gap-2 py-2">
                <span>
                  {entry.action} by {entry.actor}
                </span>
                <time className="shrink-0 font-mono text-3xs text-cd-muted">
                  {new Date(entry.createdAt).toLocaleString()}
                </time>
              </li>
            ))}
          </ul>
        )}
      </section>

      {error ? <p className="text-xs text-cd-muted">{error}</p> : null}
    </div>
  );
}
