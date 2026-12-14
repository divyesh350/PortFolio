/**
 * @file v11-providers-card.tsx
 * @description Monochrome Settings card for JARVIS v11 expanded LLM providers and
 *              Neon DR URL (`nvidia_api_key`, `cloudflare_account_id`, `cloudflare_api_token`,
 *              `kilo_gateway_enabled`, `local_llm_url`, `neon_backup_url`).
 *
 * @responsibilities
 * - Fetch masked secret statuses from `GET /api/admin/settings/providers`.
 * - Save/clear encrypted v11 keys via `POST / DELETE /api/admin/settings/providers`.
 * - Maintain strict monochrome Command Deck styling.
 *
 * @author Divyesh
 * @created 2026-12-07
 */

"use client";

import { useEffect, useState } from "react";
import { Cpu, Lock, Trash2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { apiFetchJson, apiMutateJson } from "@/lib/http/api-client";

interface SecretStatusItem {
  configured: boolean;
  source: string;
  lastFour: string | null;
  updatedAt: string | null;
}

const V11_ENV_PREFIX: Record<string, RegExp> = {
  nvidia_api_key: /^NVIDIA_API_KEY\s*=\s*/i,
  cloudflare_account_id: /^CLOUDFLARE_ACCOUNT_ID\s*=\s*/i,
  cloudflare_api_token: /^CLOUDFLARE_API_TOKEN\s*=\s*/i,
  kilo_gateway_enabled: /^KILO_GATEWAY_ENABLED\s*=\s*/i,
  local_llm_url: /^LOCAL_LLM_URL\s*=\s*/i,
  neon_backup_url: /^NEON_BACKUP_URL\s*=\s*/i,
};

/** Strips env-line prefixes, quotes, and stray whitespace from pasted keys. */
function normalizeV11Paste(key: string, raw: string): string {
  const prefix = V11_ENV_PREFIX[key];
  let value = raw.trim();
  if (prefix) value = value.replace(prefix, "");
  value = value.replace(/^["']|["']$/g, "").trim();
  if (key === "kilo_gateway_enabled") {
    const lowered = value.toLowerCase();
    if (
      lowered === "1" ||
      lowered === "yes" ||
      lowered === "on" ||
      lowered === "true"
    ) {
      return "true";
    }
    if (
      lowered === "0" ||
      lowered === "no" ||
      lowered === "off" ||
      lowered === "false"
    ) {
      return "false";
    }
  }
  if (key === "neon_backup_url" || key === "local_llm_url") return value;
  return value.replace(/\s+/g, "");
}

const V11_FIELDS = [
  {
    key: "nvidia_api_key",
    label: "NVIDIA NIM API Key",
    placeholder:
      "nvapi-... (nemotron-3-ultra & deepseek-v4.1-flash; non-public only)",
    secret: true,
  },
  {
    key: "cloudflare_account_id",
    label: "Cloudflare Account ID",
    placeholder: "32-hex Cloudflare Account ID for Workers AI",
    secret: false,
  },
  {
    key: "cloudflare_api_token",
    label: "Cloudflare Workers AI Token",
    placeholder: "Cloudflare API token (Workers AI Read/Run)",
    secret: true,
  },
  {
    key: "kilo_gateway_enabled",
    label: "Kilo Code Gateway Enabled",
    placeholder: "true or false (public/non-private background offload)",
    secret: false,
  },
  {
    key: "local_llm_url",
    label: "Local CPU LLM URL (PowerInfer / llama.cpp)",
    placeholder: "http://local-llm:8080/v1",
    secret: false,
  },
  {
    key: "neon_backup_url",
    label: "Neon Singapore DR Backup URL",
    placeholder: "postgresql://...neon.tech/neondb?sslmode=verify-full",
    secret: true,
  },
] as const;

export function V11ProvidersCard() {
  const [statuses, setStatuses] = useState<Record<string, SecretStatusItem>>(
    {},
  );
  const [values, setValues] = useState<Record<string, string>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    void apiFetchJson<{ statuses: Record<string, SecretStatusItem> }>(
      "/api/admin/settings/providers",
      { signal: controller.signal },
    )
      .then((res) => {
        if (res?.statuses) setStatuses(res.statuses);
      })
      .catch(() => {});
    return () => controller.abort();
  }, []);

  async function saveField(key: string, label: string) {
    const raw = normalizeV11Paste(key, values[key] || "");
    if (!raw) return;
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await apiMutateJson<{
        statuses?: Record<string, SecretStatusItem>;
      }>("/api/admin/settings/providers", { [key]: raw });
      const saved = res?.statuses?.[key];
      if (!saved || saved.source !== "database") {
        throw new Error(
          `${label} was not stored. Paste the value and try again.`,
        );
      }
      setStatuses(res.statuses ?? {});
      setValues((prev) => ({ ...prev, [key]: "" }));
      setFeedback(
        `Saved ${label}. Stored encrypted${saved.lastFour ? `, ending ${saved.lastFour}` : ""}.`,
      );
    } catch (err) {
      setFeedback(
        err instanceof Error ? err.message : "Failed saving v11 key.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function clearField(key: string, label: string) {
    setBusyKey(key);
    setFeedback(null);
    try {
      const res = await apiMutateJson<{
        statuses?: Record<string, SecretStatusItem>;
      }>(
        `/api/admin/settings/providers?key=${encodeURIComponent(key)}`,
        undefined,
        "DELETE",
      );
      if (res?.statuses) setStatuses(res.statuses);
      setFeedback(
        `Cleared the saved ${label}. Environment fallback is used when one is set.`,
      );
    } catch (err) {
      setFeedback(
        err instanceof Error ? err.message : "Failed clearing v11 key.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  return (
    <Card className="space-y-4 border-line p-5">
      <div className="flex flex-wrap items-center justify-between gap-2 border-b border-line pb-3">
        <div className="flex items-center gap-3">
          <div className="flex size-8 shrink-0 items-center justify-center rounded-md border border-line bg-line/20 text-ink">
            <Cpu className="size-4 text-ink" aria-hidden="true" />
          </div>
          <div>
            <h3 className="font-display text-base font-bold text-ink uppercase">
              v11 Smart Offload &amp; Sovereign Infra Keys
            </h3>
            <p className="font-mono text-xs text-mute">
              NVIDIA NIM, Cloudflare Workers AI, Kilo Code Gateway, Local CPU
              LLM &amp; Neon DR URL.
            </p>
          </div>
        </div>
        <Badge className="border-line-strong bg-ink/10 font-mono text-2xs text-ink">
          v11 Router
        </Badge>
      </div>

      {feedback ? (
        <p className="rounded-md border border-line bg-surface/50 px-3 py-2 font-mono text-xs text-ink">
          {feedback}
        </p>
      ) : null}

      <div className="space-y-3">
        {V11_FIELDS.map((field) => {
          const st = statuses[field.key];
          const isConfigured = Boolean(st?.configured);
          const isSaving = busyKey === field.key;
          return (
            <div
              key={field.key}
              className="space-y-2 rounded-md border border-line bg-surface/30 p-3"
            >
              <div className="flex items-center justify-between gap-2">
                <label
                  htmlFor={`v11-${field.key}`}
                  className="font-mono text-2xs tracking-wider text-mute uppercase"
                >
                  {field.label}
                </label>
                <span className="font-mono text-2xs text-ink">
                  {isConfigured
                    ? `${st?.source === "database" ? "DB" : "Env"} •••• ${st?.lastFour ?? ""}`
                    : "Not set"}
                </span>
              </div>
              <div className="flex flex-col gap-2 sm:flex-row">
                <Input
                  id={`v11-${field.key}`}
                  type={field.secret ? "password" : "text"}
                  autoComplete="off"
                  placeholder={field.placeholder}
                  value={values[field.key] || ""}
                  onChange={(e) =>
                    setValues((prev) => ({
                      ...prev,
                      [field.key]: e.target.value,
                    }))
                  }
                  className="h-9 flex-1 border-line bg-bg font-mono text-xs text-ink"
                  disabled={isSaving}
                />
                <Button
                  type="button"
                  size="sm"
                  disabled={isSaving || !(values[field.key] || "").trim()}
                  onClick={() => void saveField(field.key, field.label)}
                  className="h-9 shrink-0 gap-1 bg-cd-btn-bg font-mono text-xs font-bold text-bg hover:bg-white"
                >
                  <Lock className="size-3.5" aria-hidden="true" />
                  Save
                </Button>
                {st?.source === "database" ? (
                  <Button
                    type="button"
                    size="sm"
                    variant="ghost"
                    disabled={isSaving}
                    onClick={() => void clearField(field.key, field.label)}
                    className="h-9 shrink-0 gap-1 border border-line font-mono text-xs text-mute hover:border-red/40 hover:text-red"
                  >
                    <Trash2 className="size-3.5" aria-hidden="true" />
                    Clear
                  </Button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
    </Card>
  );
}
