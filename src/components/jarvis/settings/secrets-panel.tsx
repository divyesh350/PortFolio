import { Badge } from "@/components/ui/badge";
import { Check, KeyRound, Trash2, Zap } from "lucide-react";
import { SECRET_CATEGORIES } from "./settings-model";
import type { SettingsWorkspace } from "./use-settings-workspace";
export default function SecretsPanel({
  setSecretCategory,
  secretCategory,
  filteredSecrets,
  secretDrafts,
  setSecretDrafts,
  secretBusy,
  handleSaveSecret,
  handleTestSecret,
  handleDeleteSecret,
}: SettingsWorkspace) {
  return (
    <>
      <section className="mb-6 rounded-xl border border-cd-line bg-cd-surface/85 p-5 backdrop-blur-md">
        <div className="mb-4 flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="flex items-center gap-2 font-mono text-3xs tracking-label text-cd-muted uppercase">
              <KeyRound className="size-3.5" aria-hidden="true" />
              Encrypted API Keys Vault (DB AES-256-GCM + .env fallback)
            </h2>
            <p className="mt-1 text-xs text-cd-muted">
              Add keys directly from UI to unlock LLM providers, Whisper voice,
              Firecrawl / Google Places research, and Cloud Browsers.
            </p>
          </div>
          <div className="flex flex-wrap gap-1.5">
            {SECRET_CATEGORIES.map((cat) => (
              <button
                key={cat.id}
                type="button"
                onClick={() => setSecretCategory(cat.id)}
                className={`rounded-full border px-2.5 py-1 font-mono text-3xs uppercase transition-colors ${
                  secretCategory === cat.id
                    ? "border-cd-text bg-cd-btn-bg font-semibold text-cd-btn-ink"
                    : "border-cd-line bg-cd-bg text-cd-muted hover:text-cd-text"
                }`}
              >
                {cat.label}
              </button>
            ))}
          </div>
        </div>

        <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
          {filteredSecrets.map((sec) => (
            <div
              key={sec.keyName}
              className="rounded-lg border border-cd-line bg-cd-bg/65 p-3"
            >
              <div className="flex items-start justify-between gap-2">
                <div className="min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="text-xs font-semibold text-cd-text">
                      {sec.label}
                    </span>
                    <span className="font-mono text-3xs text-cd-faint">
                      {sec.envName}
                    </span>
                  </div>
                  <p className="mt-0.5 text-2xs text-cd-muted">{sec.hint}</p>
                </div>
                <Badge
                  dot
                  tone={
                    sec.source === "db" || sec.source === "env"
                      ? "ok"
                      : "default"
                  }
                >
                  {sec.source === "db"
                    ? `DB ·••${sec.lastFour ?? ""}`
                    : sec.source === "env"
                      ? `.env ·••${sec.lastFour ?? ""}`
                      : "not set"}
                </Badge>
              </div>

              <div className="mt-2.5 flex items-center gap-2">
                <input
                  type="password"
                  autoComplete="new-password"
                  value={secretDrafts[sec.keyName] ?? ""}
                  onChange={(e) =>
                    setSecretDrafts((prev) => ({
                      ...prev,
                      [sec.keyName]: e.target.value,
                    }))
                  }
                  placeholder={
                    sec.configured
                      ? `Replace key (ends in ${sec.lastFour ?? "••••"})`
                      : `Paste ${sec.envName}`
                  }
                  className="min-w-0 flex-1 rounded-md border border-cd-line bg-cd-surface px-2.5 py-1.5 font-mono text-xs text-cd-text outline-none focus:border-cd-text"
                />
                <button
                  type="button"
                  disabled={
                    !secretDrafts[sec.keyName]?.trim() ||
                    secretBusy === sec.keyName
                  }
                  onClick={() => void handleSaveSecret(sec.keyName)}
                  className="inline-flex items-center gap-1 rounded-md bg-cd-btn-bg px-2.5 py-1.5 font-mono text-3xs font-semibold text-cd-btn-ink uppercase disabled:opacity-40"
                >
                  <Check className="size-3" aria-hidden="true" />
                  Save
                </button>
                {sec.testable && sec.configured ? (
                  <button
                    type="button"
                    disabled={secretBusy === `test:${sec.keyName}`}
                    onClick={() => void handleTestSecret(sec.keyName)}
                    className="inline-flex items-center gap-1 rounded-md border border-cd-line px-2 py-1.5 font-mono text-3xs text-cd-text uppercase hover:border-cd-text"
                  >
                    <Zap className="size-3" aria-hidden="true" />
                    Test
                  </button>
                ) : null}
                {sec.source === "db" ? (
                  <button
                    type="button"
                    title="Remove DB key override"
                    disabled={secretBusy === `del:${sec.keyName}`}
                    onClick={() => void handleDeleteSecret(sec.keyName)}
                    className="rounded-md border border-cd-line p-1.5 text-cd-muted hover:border-cd-bad hover:text-cd-bad"
                  >
                    <Trash2 className="size-3" aria-hidden="true" />
                  </button>
                ) : null}
              </div>
              {sec.lastTestStatus ? (
                <div className="mt-1 font-mono text-3xs text-cd-muted">
                  Last check: {sec.lastTestStatus}
                </div>
              ) : null}
            </div>
          ))}
        </div>
      </section>
    </>
  );
}
