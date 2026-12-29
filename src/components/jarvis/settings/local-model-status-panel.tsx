"use client";

/**
 * @file local-model-status-panel.tsx
 * @description Admin-only sanitized JARVIS Core local inference status card.
 *              Separates Installed/Configured, Reachability/Health, and
 *              Certification/Active Profiles — never exposes raw prompts or
 *              lets UI toggles override server-side certification gates.
 */

export interface LocalModelStatus {
  envEnabled: boolean;
  mode: "off" | "shadow" | "canary" | "auto";
  killSwitchPaused: boolean;
  effectiveState: string;
  manifestStatus: string;
  manifestReason: string;
  modelId: string;
  certifiedProfiles: Array<{
    profile: string;
    status: string;
    validUntil?: string | null;
  }>;
  breakerOpen: boolean;
  canaryPercent: number;
}

export default function LocalModelStatusPanel({
  status,
  onTogglePause,
  busy = false,
}: {
  status?: LocalModelStatus | null;
  onTogglePause?: (paused: boolean) => void;
  busy?: boolean;
}) {
  const effective = status ?? {
    envEnabled: false,
    mode: "off" as const,
    killSwitchPaused: false,
    effectiveState: "offline",
    manifestStatus: "missing",
    manifestReason: "manifest_missing",
    modelId: "jarvis-core-v1",
    certifiedProfiles: [],
    breakerOpen: false,
    canaryPercent: 0,
  };

  return (
    <section className="rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
      <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
        <div>
          <h3 className="font-mono text-3xs tracking-label text-cd-muted uppercase">
            Local JARVIS Core (Optional CPU Sidecar)
          </h3>
          <p className="mt-0.5 text-xs text-cd-muted">
            Model{" "}
            <code className="font-mono text-cd-text">{effective.modelId}</code>{" "}
            · Mode{" "}
            <code className="font-mono text-cd-text">{effective.mode}</code>
          </p>
        </div>
        {onTogglePause ? (
          <button
            type="button"
            disabled={busy}
            onClick={() => onTogglePause(!effective.killSwitchPaused)}
            className="rounded-lg border border-cd-line bg-cd-bg px-3 py-1.5 font-mono text-3xs text-cd-text uppercase disabled:opacity-50"
          >
            {effective.killSwitchPaused
              ? "Resume Eligible"
              : "Pause Local (Kill Switch)"}
          </button>
        ) : null}
      </div>

      <dl className="grid grid-cols-2 gap-3 text-xs md:grid-cols-4">
        <div className="rounded-lg border border-cd-line bg-cd-bg/50 p-2.5">
          <dt className="font-mono text-3xs text-cd-muted uppercase">
            Configured
          </dt>
          <dd className="mt-1 font-medium text-cd-text">
            {effective.envEnabled ? "Enabled" : "Off (default)"}
          </dd>
        </div>
        <div className="rounded-lg border border-cd-line bg-cd-bg/50 p-2.5">
          <dt className="font-mono text-3xs text-cd-muted uppercase">
            Runtime state
          </dt>
          <dd className="mt-1 font-medium text-cd-text">
            {effective.effectiveState}
          </dd>
        </div>
        <div className="rounded-lg border border-cd-line bg-cd-bg/50 p-2.5">
          <dt className="font-mono text-3xs text-cd-muted uppercase">
            Manifest
          </dt>
          <dd className="mt-1 font-medium text-cd-text">
            {effective.manifestStatus}
            {effective.manifestReason !== "ok"
              ? ` (${effective.manifestReason})`
              : ""}
          </dd>
        </div>
        <div className="rounded-lg border border-cd-line bg-cd-bg/50 p-2.5">
          <dt className="font-mono text-3xs text-cd-muted uppercase">
            Circuit breaker
          </dt>
          <dd className="mt-1 font-medium text-cd-text">
            {effective.breakerOpen ? "Open (cooldown)" : "Closed"}
          </dd>
        </div>
      </dl>

      <div className="mt-3 text-xs text-cd-muted">
        {effective.certifiedProfiles.length === 0 ? (
          <p>
            No profiles are currently certified for local traffic. All requests
            route to eligible cloud models.
          </p>
        ) : (
          <p>
            Certified profiles:{" "}
            {effective.certifiedProfiles
              .map((p) => `${p.profile} (${p.status})`)
              .join(", ")}
            {effective.mode === "canary"
              ? ` · Canary ${effective.canaryPercent}%`
              : ""}
          </p>
        )}
      </div>
    </section>
  );
}
