/**
 * @file inngest-secret-service.ts
 * @description AES-256-GCM encrypted storage & DB-then-env resolution for Inngest single-deploy
 *              credentials (`inngest_event_key`, `inngest_signing_key`,
 *              `inngest_signing_key_fallback`, `inngest_dev`). Strictly isolated from
 *              `CachedProviderKeys` (`jarvis:hot:keys:v1`) so LLM turn latency stays unaffected.
 *
 * @responsibilities
 * - Resolve Inngest credentials with Neon `ProviderSecret` precedence over `.env` variables.
 * - Hydrate singleton `inngest` client env vars lazily via `client.setEnvVars(...)`.
 * - Encrypt & upsert Inngest keys cleanly into `ProviderSecret`.
 * - Clear stored DB secrets restoring `.env` fallback.
 * - Return sanitized status metadata without exposing event or signing key plaintext.
 * - Probe the Inngest Events API cleanly (`jarvis/health.ping`) for live Event Key validation.
 *
 * @dependencies
 * - @/server/crypto/provider-encryption: decryptSecret, encryptSecret
 * - @/server/db/prisma: getPrisma
 *
 * @usedBy
 * - src/app/api/inngest/route.ts
 * - src/server/jarvis/jobs/execution-router.ts
 * - src/app/api/admin/settings/inngest/route.ts
 * - src/app/admin/(dashboard)/settings/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";

export const INNGEST_SECRET_KINDS = [
  "inngest_event_key",
  "inngest_signing_key",
  "inngest_signing_key_fallback",
  "inngest_dev",
] as const;

export type InngestSecretKind = (typeof INNGEST_SECRET_KINDS)[number];

export const INNGEST_ENV_MAP: Record<InngestSecretKind, string> = {
  inngest_event_key: "INNGEST_EVENT_KEY",
  inngest_signing_key: "INNGEST_SIGNING_KEY",
  inngest_signing_key_fallback: "INNGEST_SIGNING_KEY_FALLBACK",
  inngest_dev: "INNGEST_DEV",
};

export const INNGEST_SECRET_LABELS: Record<
  InngestSecretKind,
  { name: string; description: string; sensitive: boolean; placeholder: string }
> = {
  inngest_event_key: {
    name: "Inngest Event Key",
    description:
      "Production Event Key from Inngest Cloud (Manage -> Event Keys) used by dispatchJarvisJob() to send durable pipeline events.",
    sensitive: true,
    placeholder: "Paste your Inngest Event Key",
  },
  inngest_signing_key: {
    name: "Inngest Signing Key",
    description:
      "Signing Key from Inngest Cloud (Manage -> Signing Key) used by /api/inngest to verify incoming webhooks and app sync.",
    sensitive: true,
    placeholder: "signkey-prod-xxxxxxxxxxxxxxxxxxxxxxxx",
  },
  inngest_signing_key_fallback: {
    name: "Fallback Signing Key (Optional)",
    description:
      "Optional secondary signing key kept active during zero-downtime key rotation in Inngest Cloud.",
    sensitive: true,
    placeholder: "signkey-prod-xxxxxxxxxxxxxxxxxxxxxxxx (optional)",
  },
  inngest_dev: {
    name: "Dev Server / Mode Override (Optional)",
    description:
      "Leave as '0' for Inngest Cloud, or enter '1' / local Dev URL (e.g. http://127.0.0.1:8288) for local inngest-cli dev mode.",
    sensitive: false,
    placeholder: "0 (Cloud) or 1 / http://127.0.0.1:8288",
  },
};

export interface InngestResolvedConfig {
  eventKey: string | null;
  signingKey: string | null;
  signingKeyFallback: string | null;
  inngestDev: string | null;
  isDevMode: boolean;
  canSend: boolean;
  canVerifyCallbacks: boolean;
  configured: boolean;
}

export interface InngestSecretFieldStatus {
  kind: InngestSecretKind;
  name: string;
  description: string;
  sensitive: boolean;
  source: "database" | "environment" | "missing";
  lastFour: string | null;
  displayValue: string | null;
  updatedAt: Date | null;
}

export interface InngestSettingsStatus {
  configured: boolean;
  canSend: boolean;
  canVerifyCallbacks: boolean;
  isDevMode: boolean;
  fields: Record<InngestSecretKind, InngestSecretFieldStatus>;
}

export interface InngestSecretStore {
  findMany(args: {
    where?: { provider?: { in: string[] } };
    select?: {
      provider?: boolean;
      ciphertext?: boolean;
      iv?: boolean;
      authTag?: boolean;
      lastFour?: boolean;
      updatedAt?: boolean;
    };
  }): Promise<
    Array<{
      provider: string;
      ciphertext?: string;
      iv?: string;
      authTag?: string;
      lastFour?: string | null;
      updatedAt?: Date | null;
    }>
  >;
  upsert(args: {
    where: { provider: string };
    update: unknown;
    create: unknown;
  }): Promise<unknown>;
  deleteMany(args: { where: { provider: { in: string[] } } }): Promise<unknown>;
}

export interface OptionalInngestPrismaClient {
  providerSecret?: InngestSecretStore;
}

function getLastFour(value: string): string {
  return value.length > 4 ? value.slice(-4) : value;
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

export function isInngestDevEnabled(raw: string | null | undefined): boolean {
  if (!raw) return false;
  const trimmed = raw.trim().toLowerCase();
  if (!trimmed || trimmed === "0" || trimmed === "false") return false;
  if (trimmed === "1" || trimmed === "true") return true;
  return /^https?:\/\//i.test(trimmed);
}

/**
 * Validates and normalizes `INNGEST_DEV` (`0 | 1 | true | false | http(s)://url`).
 */
export function normalizeInngestDevValue(raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  const lower = trimmed.toLowerCase();
  if (lower === "0" || lower === "1" || lower === "true" || lower === "false") {
    return lower;
  }
  if (/^https?:\/\/\S+$/i.test(trimmed)) {
    return trimmed.replace(/\/+$/, "");
  }
  throw new Error(
    "Inngest Dev Mode must be '0', '1', or an http(s):// Dev Server URL.",
  );
}

function validateInngestKeyValue(kind: InngestSecretKind, raw: string): string {
  const trimmed = raw.trim();
  if (!trimmed) return "";
  if (kind === "inngest_dev") {
    return normalizeInngestDevValue(trimmed);
  }
  if (/\s/.test(trimmed)) {
    throw new Error(
      `${INNGEST_SECRET_LABELS[kind].name} must not contain whitespace or line breaks.`,
    );
  }
  if (trimmed.length < 8) {
    throw new Error(
      `${INNGEST_SECRET_LABELS[kind].name} looks too short (expected >= 8 chars).`,
    );
  }
  return trimmed;
}

/**
 * Resolves Inngest configuration with encrypted DB secrets taking precedence over `.env`.
 */
export async function resolveInngestConfig(
  prismaOverride?: OptionalInngestPrismaClient | null,
): Promise<InngestResolvedConfig> {
  const resolved: Record<InngestSecretKind, string | null> = {
    inngest_event_key:
      process.env[INNGEST_ENV_MAP.inngest_event_key]?.trim() || null,
    inngest_signing_key:
      process.env[INNGEST_ENV_MAP.inngest_signing_key]?.trim() || null,
    inngest_signing_key_fallback:
      process.env[INNGEST_ENV_MAP.inngest_signing_key_fallback]?.trim() || null,
    inngest_dev: process.env[INNGEST_ENV_MAP.inngest_dev]?.trim() || null,
  };

  const skipDefaultDb =
    prismaOverride === null ||
    (prismaOverride === undefined &&
      isTestRuntime() &&
      !process.env.DATABASE_URL);

  if (!skipDefaultDb) {
    try {
      const prisma = (prismaOverride ??
        getPrisma()) as unknown as OptionalInngestPrismaClient;
      if (prisma?.providerSecret?.findMany) {
        const rows = await prisma.providerSecret.findMany({
          where: { provider: { in: [...INNGEST_SECRET_KINDS] } },
          select: {
            provider: true,
            ciphertext: true,
            iv: true,
            authTag: true,
          },
        });

        for (const row of rows) {
          if (
            !INNGEST_SECRET_KINDS.includes(row.provider as InngestSecretKind)
          ) {
            continue;
          }
          if (!row.ciphertext || !row.iv || !row.authTag) continue;
          try {
            const plain = decryptSecret({
              ciphertext: row.ciphertext,
              iv: row.iv,
              authTag: row.authTag,
            }).trim();
            if (plain) {
              resolved[row.provider as InngestSecretKind] = plain;
            }
          } catch {
            // Keep env fallback if decryption fails
          }
        }
      }
    } catch {
      // Keep env fallback when DB pool is unavailable
    }
  }

  const eventKey = resolved.inngest_event_key;
  const signingKey = resolved.inngest_signing_key;
  const signingKeyFallback = resolved.inngest_signing_key_fallback;
  const inngestDev = resolved.inngest_dev;
  const isDevMode = isInngestDevEnabled(inngestDev);
  const canSend = isDevMode || Boolean(eventKey);
  const canVerifyCallbacks = isDevMode || Boolean(signingKey);
  const configured = isDevMode || Boolean(eventKey && signingKey);

  return {
    eventKey,
    signingKey,
    signingKeyFallback,
    inngestDev,
    isDevMode,
    canSend,
    canVerifyCallbacks,
    configured,
  };
}

/**
 * Computes a deterministic non-secret fingerprint for memoizing `serve(...)`
 * handlers per active Inngest configuration without retaining plaintext logic elsewhere.
 */
export function getInngestConfigFingerprint(
  config: InngestResolvedConfig,
): string {
  return [
    config.eventKey ?? "",
    config.signingKey ?? "",
    config.signingKeyFallback ?? "",
    config.inngestDev ?? "",
  ].join("\u0000");
}

const INNGEST_CONFIG_CACHE_TTL_MS = 60_000;
let _inngestConfigCache: {
  config: InngestResolvedConfig;
  expiresAt: number;
} | null = null;

/**
 * Clears the process-local Inngest config cache so admin key updates take effect immediately.
 */
export function invalidateInngestConfigCache(): void {
  _inngestConfigCache = null;
}

/**
 * Resolves Inngest configuration with a 60s module-level cache (bypassed when `prismaOverride`
 * is passed in tests). Cleared automatically by save/clear credential helpers.
 */
export async function resolveInngestConfigCached(
  prismaOverride?: OptionalInngestPrismaClient | null,
): Promise<InngestResolvedConfig> {
  if (prismaOverride !== undefined) {
    return resolveInngestConfig(prismaOverride);
  }
  const now = Date.now();
  if (_inngestConfigCache && now < _inngestConfigCache.expiresAt) {
    return _inngestConfigCache.config;
  }
  const config = await resolveInngestConfig();
  _inngestConfigCache = {
    config,
    expiresAt: now + INNGEST_CONFIG_CACHE_TTL_MS,
  };
  return config;
}

/**
 * Hydrates a target Inngest client's runtime environment and `options` lazily using DB-first config.
 * Syncing `options` ensures `InngestCommHandler.initRequest()` (which resets `_env` from `process.env`)
 * cannot clobber DB-stored signing/event keys when an older value exists in `.env`.
 */
export function applyInngestConfigToClient(
  client: {
    setEnvVars: (env?: Record<string, string | undefined>) => unknown;
  },
  config: InngestResolvedConfig,
): void {
  client.setEnvVars({
    INNGEST_EVENT_KEY: config.eventKey ?? undefined,
    INNGEST_SIGNING_KEY: config.signingKey ?? undefined,
    INNGEST_SIGNING_KEY_FALLBACK: config.signingKeyFallback ?? undefined,
    INNGEST_DEV: config.inngestDev ?? undefined,
  });

  // Inngest's private `options` field holds constructor overrides checked ahead of `_env`.
  const internalClient = client as unknown as {
    options?: Record<string, unknown>;
  };
  const opts = internalClient.options;
  if (opts && typeof opts === "object") {
    opts.eventKey = config.eventKey ?? undefined;
    opts.signingKey = config.signingKey ?? undefined;
    opts.signingKeyFallback = config.signingKeyFallback ?? undefined;
    if (config.inngestDev) {
      opts.isDev = config.isDevMode;
      opts.baseUrl = /^https?:\/\//i.test(config.inngestDev)
        ? config.inngestDev
        : undefined;
    } else {
      opts.isDev = undefined;
      opts.baseUrl = undefined;
    }
  }
}

/**
 * Resolves Inngest configuration from DB/env (60s cached) and applies it to `client`.
 */
export async function hydrateInngestClientFromDb(
  client: {
    setEnvVars: (env?: Record<string, string | undefined>) => unknown;
  },
  prismaOverride?: OptionalInngestPrismaClient | null,
): Promise<InngestResolvedConfig> {
  const config = await resolveInngestConfigCached(prismaOverride);
  applyInngestConfigToClient(client, config);
  return config;
}

/**
 * Returns sanitized Inngest status metadata for /admin/settings without leaking plaintext keys.
 */
export async function getInngestSettingsStatus(
  prismaOverride?: OptionalInngestPrismaClient | null,
): Promise<InngestSettingsStatus> {
  const rowMap = new Map<
    string,
    {
      provider: string;
      ciphertext?: string;
      iv?: string;
      authTag?: string;
      lastFour?: string | null;
      updatedAt?: Date | null;
    }
  >();

  const skipDefaultDb =
    prismaOverride === null ||
    (prismaOverride === undefined &&
      isTestRuntime() &&
      !process.env.DATABASE_URL);

  if (!skipDefaultDb) {
    try {
      const prisma = (prismaOverride ??
        getPrisma()) as unknown as OptionalInngestPrismaClient;
      if (prisma?.providerSecret?.findMany) {
        const rows = await prisma.providerSecret.findMany({
          where: { provider: { in: [...INNGEST_SECRET_KINDS] } },
          select: {
            provider: true,
            ciphertext: true,
            iv: true,
            authTag: true,
            lastFour: true,
            updatedAt: true,
          },
        });
        for (const row of rows) {
          rowMap.set(row.provider, row);
        }
      }
    } catch {
      // Fall back to environment metadata only
    }
  }

  const fields = {} as Record<InngestSecretKind, InngestSecretFieldStatus>;

  for (const kind of INNGEST_SECRET_KINDS) {
    const meta = INNGEST_SECRET_LABELS[kind];
    const dbRow = rowMap.get(kind);
    const envVal = process.env[INNGEST_ENV_MAP[kind]]?.trim() || null;

    let source: "database" | "environment" | "missing" = "missing";
    let lastFour: string | null = null;
    let displayValue: string | null = null;
    let updatedAt: Date | null = null;

    if (dbRow?.lastFour) {
      source = "database";
      lastFour = dbRow.lastFour;
      updatedAt = dbRow.updatedAt ?? null;
      if (!meta.sensitive && dbRow.ciphertext && dbRow.iv && dbRow.authTag) {
        try {
          displayValue = decryptSecret({
            ciphertext: dbRow.ciphertext,
            iv: dbRow.iv,
            authTag: dbRow.authTag,
          }).trim();
        } catch {
          displayValue = null;
        }
      }
    } else if (envVal) {
      source = "environment";
      lastFour = getLastFour(envVal);
      if (!meta.sensitive) {
        displayValue = envVal;
      }
    }

    fields[kind] = {
      kind,
      name: meta.name,
      description: meta.description,
      sensitive: meta.sensitive,
      source,
      lastFour,
      displayValue,
      updatedAt,
    };
  }

  const resolved = await resolveInngestConfig(prismaOverride);

  return {
    configured: resolved.configured,
    canSend: resolved.canSend,
    canVerifyCallbacks: resolved.canVerifyCallbacks,
    isDevMode: resolved.isDevMode,
    fields,
  };
}

/**
 * Encrypts and persists one or more Inngest credential fields in `ProviderSecret`.
 */
export async function saveInngestCredentials(
  input: Partial<Record<InngestSecretKind, string>>,
  prismaOverride?: OptionalInngestPrismaClient,
): Promise<InngestSettingsStatus> {
  const prisma = (prismaOverride ??
    getPrisma()) as unknown as OptionalInngestPrismaClient;
  if (!prisma?.providerSecret?.upsert) {
    throw new Error("ProviderSecret storage is unavailable.");
  }

  const entriesToSave: Array<{ kind: InngestSecretKind; value: string }> = [];

  for (const kind of INNGEST_SECRET_KINDS) {
    const raw = input[kind];
    if (typeof raw !== "string") continue;
    const normalized = validateInngestKeyValue(kind, raw);
    if (!normalized) continue;
    entriesToSave.push({ kind, value: normalized });
  }

  if (entriesToSave.length === 0) {
    throw new Error("Provide at least one Inngest key or setting to save.");
  }

  for (const entry of entriesToSave) {
    const encrypted = encryptSecret(entry.value);
    await prisma.providerSecret.upsert({
      where: { provider: entry.kind },
      update: {
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        lastFour: encrypted.lastFour,
        updatedAt: new Date(),
      },
      create: {
        provider: entry.kind,
        ciphertext: encrypted.ciphertext,
        iv: encrypted.iv,
        authTag: encrypted.authTag,
        lastFour: encrypted.lastFour,
      },
    });
  }

  invalidateInngestConfigCache();
  return getInngestSettingsStatus(prismaOverride);
}

/**
 * Deletes stored DB Inngest secrets (one field or all) restoring `.env` fallback cleanly.
 */
export async function clearInngestCredentials(
  kind?: InngestSecretKind,
  prismaOverride?: OptionalInngestPrismaClient,
): Promise<InngestSettingsStatus> {
  const prisma = (prismaOverride ??
    getPrisma()) as unknown as OptionalInngestPrismaClient;
  if (prisma?.providerSecret?.deleteMany) {
    await prisma.providerSecret.deleteMany({
      where: {
        provider: {
          in: kind ? [kind] : [...INNGEST_SECRET_KINDS],
        },
      },
    });
  }
  invalidateInngestConfigCache();
  return getInngestSettingsStatus(prismaOverride);
}

/**
 * Verifies the configured (or form-overridden) Inngest Event Key against the Inngest Events API
 * by sending a harmless unregistered `jarvis/health.ping` probe event.
 */
export async function testInngestConnection(options?: {
  configOverride?: Partial<InngestResolvedConfig>;
  fetchImpl?: typeof fetch;
  prismaOverride?: OptionalInngestPrismaClient | null;
}): Promise<{
  ok: boolean;
  mode: "cloud" | "dev";
  latencyMs: number;
  hasSigningKey: boolean;
  eventIds?: string[];
  error?: string;
}> {
  const startMs = performance.now();
  const base = await resolveInngestConfig(options?.prismaOverride);
  const eventKey =
    options?.configOverride?.eventKey?.trim() || base.eventKey || null;
  const signingKey =
    options?.configOverride?.signingKey?.trim() || base.signingKey || null;
  const inngestDev =
    options?.configOverride?.inngestDev?.trim() || base.inngestDev || null;
  const isDevMode = isInngestDevEnabled(inngestDev);
  const mode: "cloud" | "dev" = isDevMode ? "dev" : "cloud";

  if (!isDevMode && !eventKey) {
    return {
      ok: false,
      mode,
      latencyMs: Math.round(performance.now() - startMs),
      hasSigningKey: Boolean(signingKey),
      error: "Inngest Event Key is missing.",
    };
  }

  const eventBaseUrl = isDevMode
    ? /^https?:\/\//i.test(inngestDev ?? "")
      ? inngestDev!.replace(/\/+$/, "")
      : "http://127.0.0.1:8288"
    : "https://inn.gs";

  const targetUrl = `${eventBaseUrl}/e/${encodeURIComponent(eventKey ?? "local")}`;

  try {
    const fetchImpl = options?.fetchImpl ?? fetch;
    const res = await fetchImpl(targetUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        name: "jarvis/health.ping",
        data: {
          source: "admin_settings_test",
          testedAt: new Date().toISOString(),
        },
        ts: Date.now(),
      }),
    });

    const latencyMs = Math.round(performance.now() - startMs);
    if (!res.ok) {
      const errText = await res.text().catch(() => "");
      return {
        ok: false,
        mode,
        latencyMs,
        hasSigningKey: Boolean(signingKey),
        error: `Inngest Events API returned HTTP ${res.status}${errText ? `: ${errText.slice(0, 120)}` : ""}`,
      };
    }

    const json = (await res.json().catch(() => ({}))) as { ids?: unknown };
    const eventIds = Array.isArray(json.ids)
      ? json.ids.filter((id): id is string => typeof id === "string")
      : undefined;

    return {
      ok: true,
      mode,
      latencyMs,
      hasSigningKey: Boolean(signingKey),
      eventIds,
    };
  } catch (err) {
    return {
      ok: false,
      mode,
      latencyMs: Math.round(performance.now() - startMs),
      hasSigningKey: Boolean(signingKey),
      error:
        err instanceof Error
          ? err.message
          : "Failed to reach Inngest Events API.",
    };
  }
}
