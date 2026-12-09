/**
 * @file provider-secret-service.ts
 * @description Service layer for AI provider API key and Telegram secret resolution,
 *              AES-256-GCM storage, and admin settings status queries.
 *              Resolves database secrets first, then falls back to environment variables.
 *
 * @responsibilities
 * - Resolve API keys for LLM and embedding pipelines (Database -> Environment -> null).
 * - Resolve Telegram credentials (telegram_bot, telegram_chat, telegram_webhook) while keeping them out of AI_PROVIDERS.
 * - Encrypt and upsert secrets into ProviderSecret database model.
 * - Clear database rows to restore environment fallback.
 * - Return sanitized status without exposing ciphertext, bot token, webhook secret, or AI keys.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Database client
 * - src/server/crypto/provider-encryption.ts: AES-256-GCM encryption/decryption
 *
 * @usedBy
 * - src/server/jarvis/llm-router.ts
 * - src/server/jarvis/embedding.ts
 * - src/server/jarvis/voice-service.ts
 * - src/server/jarvis/telegram-service.ts
 * - src/server/jarvis/telegram-webhook.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/actions/settings.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getPrisma } from "@/server/db/prisma";
import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";

export const AI_PROVIDERS = [
  "groq",
  "gemini",
  "mistral",
  "openrouter",
] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const TELEGRAM_SECRET_KINDS = [
  "telegram_bot",
  "telegram_chat",
  "telegram_webhook",
] as const;
export type TelegramSecretKind = (typeof TELEGRAM_SECRET_KINDS)[number];

export const UPSTASH_SECRET_KINDS = [
  "upstash_redis_url",
  "upstash_redis_token",
  "qstash_url",
  "qstash_token",
  "qstash_current_signing_key",
  "qstash_next_signing_key",
] as const;
export type UpstashSecretKind = (typeof UPSTASH_SECRET_KINDS)[number];

export const INTEGRATION_SECRET_KINDS = ["murf", "firecrawl"] as const;
export type IntegrationSecretKind = (typeof INTEGRATION_SECRET_KINDS)[number];

export type StoredSecretKey =
  AiProvider | TelegramSecretKind | UpstashSecretKind | IntegrationSecretKind;

export const PROVIDER_ENV_MAP: Record<AiProvider, string> = {
  groq: "GROQ_API_KEY",
  gemini: "GEMINI_API_KEY",
  mistral: "MISTRAL_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

export const TELEGRAM_ENV_MAP: Record<TelegramSecretKind, string> = {
  telegram_bot: "TELEGRAM_BOT_TOKEN",
  telegram_chat: "MY_TELEGRAM_CHAT_ID",
  telegram_webhook: "TELEGRAM_WEBHOOK_SECRET",
};

export const UPSTASH_ENV_MAP: Record<UpstashSecretKind, string> = {
  upstash_redis_url: "UPSTASH_REDIS_REST_URL",
  upstash_redis_token: "UPSTASH_REDIS_REST_TOKEN",
  qstash_url: "QSTASH_URL",
  qstash_token: "QSTASH_TOKEN",
  qstash_current_signing_key: "QSTASH_CURRENT_SIGNING_KEY",
  qstash_next_signing_key: "QSTASH_NEXT_SIGNING_KEY",
};

export const INTEGRATION_ENV_MAP: Record<IntegrationSecretKind, string> = {
  murf: "MURF_API_KEY",
  firecrawl: "FIRECRAWL_API_KEY",
};

export const INTEGRATION_LABELS: Record<
  IntegrationSecretKind,
  { name: string; description: string }
> = {
  murf: {
    name: "Murf Falcon 2.1",
    description:
      "Streaming Falcon 2.1 speech synthesis for live calls and Telegram voice notes (Edge-TTS fallback on quota/cooldown).",
  },
  firecrawl: {
    name: "Firecrawl",
    description:
      "Hosted Streamable HTTP MCP web search and page scraping (falls back to keyless rate-limited calls when unset).",
  },
};

export const PROVIDER_LABELS: Record<
  AiProvider,
  { name: string; description: string }
> = {
  groq: {
    name: "Groq",
    description:
      "Fast-tier primary (gpt-oss-20b), reasoning fallback 1 (gpt-oss-120b) & Whisper STT",
  },
  gemini: {
    name: "Google Gemini",
    description:
      "Reasoning-tier primary (gemini-3.8-flash), fast fallback 1 & 768d embeddings (gemini-embedding-2)",
  },
  mistral: {
    name: "Mistral",
    description:
      "Fallback 2 on both fast & reasoning tiers (Mistral Small 4 · mistral-small-2603)",
  },
  openrouter: {
    name: "OpenRouter",
    description:
      "Fallback 3 proxy (openrouter/free) for high-availability continuity",
  },
};

export const UPSTASH_LABELS: Record<
  UpstashSecretKind,
  { name: string; description: string }
> = {
  upstash_redis_url: {
    name: "Redis REST URL",
    description:
      "Upstash Redis REST endpoint for distributed LLM cooldowns across Vercel isolates.",
  },
  upstash_redis_token: {
    name: "Redis REST Token",
    description:
      "Bearer token paired with the Redis REST URL. Stored encrypted; masked to last 4 characters.",
  },
  qstash_url: {
    name: "QStash API URL",
    description:
      "Regional endpoint from the QStash console Quickstart (e.g. qstash-us-east-1.upstash.io). Required with the token — SDK defaults to EU without it.",
  },
  qstash_token: {
    name: "QStash Token",
    description:
      "Schedules the 15-minute JARVIS tick on Hobby (replaces Vercel Cron). Saving registers the production schedule on public HTTPS.",
  },
  qstash_current_signing_key: {
    name: "QStash Current Signing Key",
    description:
      "Verifies Upstash-Signature on POST /api/cron/jarvis. Copy both keys from the QStash console.",
  },
  qstash_next_signing_key: {
    name: "QStash Next Signing Key",
    description:
      "Rotation companion for the current signing key. Enables seamless QStash key rollover.",
  },
};

export const TELEGRAM_LABELS: Record<
  TelegramSecretKind,
  { name: string; description: string }
> = {
  telegram_bot: {
    name: "Bot Token",
    description:
      "Token from @BotFather (/newbot). Stored encrypted; masked to last 4 characters.",
  },
  telegram_chat: {
    name: "Allowed Chat ID",
    description:
      "Numeric allowlist ID from @userinfobot. Encrypted at rest; shown in full to verify access.",
  },
  telegram_webhook: {
    name: "Webhook Secret",
    description:
      "URL-safe secret header verified on X-Telegram-Bot-Api-Secret-Token. Masked to last 4 characters.",
  },
};

export type KeySource = "database" | "environment" | "missing";

export interface ProviderSecretStore {
  findUnique(args: {
    where: {
      provider?: string;
      tenantId_provider?: { tenantId: string; provider: string };
    };
  }): Promise<{ ciphertext: string; iv: string; authTag: string } | null>;
  findMany(args: {
    select: { provider: boolean; lastFour: boolean; updatedAt: boolean };
  }): Promise<
    Array<{ provider: string; lastFour: string | null; updatedAt: Date | null }>
  >;
  upsert?(args: unknown): Promise<unknown>;
  deleteMany?(args: unknown): Promise<unknown>;
}

export interface ProviderPrismaClient {
  providerSecret: ProviderSecretStore;
}

export interface OptionalProviderPrismaClient {
  providerSecret?: ProviderSecretStore;
}

export interface ProviderKeyStatus {
  provider: AiProvider;
  name: string;
  description: string;
  source: KeySource;
  lastFour: string | null;
  updatedAt: Date | null;
}

export interface MaskedTelegramSecretStatus {
  kind: "telegram_bot" | "telegram_webhook";
  name: string;
  description: string;
  source: KeySource;
  lastFour: string | null;
  updatedAt: Date | null;
}

export interface TelegramChatIdStatus {
  kind: "telegram_chat";
  name: string;
  description: string;
  source: KeySource;
  lastFour: string | null;
  chatId: string | null;
  updatedAt: Date | null;
}

export interface TelegramSettingsStatus {
  botToken: MaskedTelegramSecretStatus;
  chatId: TelegramChatIdStatus;
  webhookSecret: MaskedTelegramSecretStatus;
}

export interface UpstashSecretStatus {
  kind: UpstashSecretKind;
  name: string;
  description: string;
  source: KeySource;
  lastFour: string | null;
  updatedAt: Date | null;
}

export type UpstashSettingsStatus = Record<
  UpstashSecretKind,
  UpstashSecretStatus
>;

export interface IntegrationSecretStatus {
  kind: IntegrationSecretKind;
  name: string;
  description: string;
  source: KeySource;
  lastFour: string | null;
  updatedAt: Date | null;
}

export type IntegrationSettingsStatus = Record<
  IntegrationSecretKind,
  IntegrationSecretStatus
>;

function getLastFour(value: string): string {
  return value.length > 4 ? value.slice(-4) : value;
}

const SECRET_CACHE_TTL_MS = 30_000;

interface SecretMetadataRow {
  provider: string;
  lastFour: string | null;
  updatedAt: Date | null;
}

let cachedSecretMetadata: {
  rows: SecretMetadataRow[];
  expiresAt: number;
} | null = null;

const decryptedSecretCache = new Map<
  string,
  { value: string | null; source: KeySource; expiresAt: number }
>();

const warnedDecryptKeys = new Set<string>();

/** Clears in-memory secret metadata and decrypted value caches after key mutations. */
export function clearProviderSecretCaches(): void {
  cachedSecretMetadata = null;
  decryptedSecretCache.clear();
  warnedDecryptKeys.clear();
}

async function loadSecretMetadataRows(
  client?: ProviderPrismaClient,
): Promise<SecretMetadataRow[]> {
  if (client === undefined && cachedSecretMetadata) {
    if (Date.now() < cachedSecretMetadata.expiresAt) {
      return cachedSecretMetadata.rows;
    }
    cachedSecretMetadata = null;
  }

  const prisma = client ?? getPrisma();
  const rows = await prisma.providerSecret.findMany({
    select: {
      provider: true,
      lastFour: true,
      updatedAt: true,
    },
  });

  if (client === undefined) {
    cachedSecretMetadata = {
      rows,
      expiresAt: Date.now() + SECRET_CACHE_TTL_MS,
    };
  }
  return rows;
}

/**
 * Shared DB-then-env secret resolver.
 * When an optional mock client without `providerSecret` is passed (e.g. unit tests),
 * falls back straight to env without instantiating a database pool.
 */
async function resolveStoredSecret(
  key: StoredSecretKey,
  envVarName: string | undefined,
  client?: OptionalProviderPrismaClient,
): Promise<{ value: string | null; source: KeySource }> {
  if (client === undefined) {
    const cached = decryptedSecretCache.get(key);
    if (cached && Date.now() < cached.expiresAt) {
      return { value: cached.value, source: cached.source };
    }
  }

  const cacheResult = (res: { value: string | null; source: KeySource }) => {
    if (client === undefined) {
      decryptedSecretCache.set(key, {
        ...res,
        expiresAt: Date.now() + SECRET_CACHE_TTL_MS,
      });
    }
    return res;
  };

  const prisma = client === undefined ? getPrisma() : client;

  if (prisma.providerSecret) {
    try {
      const row = await prisma.providerSecret.findUnique({
        where: { tenantId_provider: { tenantId: "default", provider: key } },
      });

      if (row && row.ciphertext && row.iv && row.authTag) {
        const decrypted = decryptSecret({
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.authTag,
        });
        if (decrypted) {
          return cacheResult({ value: decrypted, source: "database" });
        }
      }
    } catch (err) {
      if (!warnedDecryptKeys.has(key)) {
        warnedDecryptKeys.add(key);
        const msg = err instanceof Error ? err.message : String(err);
        console.warn(
          `[ProviderSecretService] Decryption failed for "${key}", using env fallback: ${msg}`,
        );
      }
    }
  }

  const envVal = envVarName ? process.env[envVarName]?.trim() : undefined;
  if (envVal) {
    return cacheResult({ value: envVal, source: "environment" });
  }

  return cacheResult({ value: null, source: "missing" });
}

/**
 * Resolves an active API key for a specified AI provider.
 * Evaluation Order: Database encrypted secret -> Environment variable -> null.
 */
export async function resolveProviderKey(
  provider: AiProvider,
  client?: ProviderPrismaClient,
): Promise<string | null> {
  const resolved = await resolveStoredSecret(
    provider,
    PROVIDER_ENV_MAP[provider],
    client,
  );
  return resolved.value;
}

/**
 * Resolves a Telegram credential from database first, then legacy environment fallback.
 */
export async function resolveTelegramSecret(
  kind: TelegramSecretKind,
  client?: OptionalProviderPrismaClient,
): Promise<string | null> {
  const resolved = await resolveStoredSecret(
    kind,
    TELEGRAM_ENV_MAP[kind],
    client,
  );
  return resolved.value;
}

/**
 * Resolves all three Telegram runtime values (Database -> Environment -> null).
 */
export async function resolveUpstashSecret(
  kind: UpstashSecretKind,
  client?: OptionalProviderPrismaClient,
): Promise<string | null> {
  const resolved = await resolveStoredSecret(
    kind,
    UPSTASH_ENV_MAP[kind],
    client,
  );
  return resolved.value;
}

export async function resolveUpstashRedisRestConfig(
  client?: OptionalProviderPrismaClient,
): Promise<{ url: string | null; token: string | null }> {
  const [url, token] = await Promise.all([
    resolveUpstashSecret("upstash_redis_url", client),
    resolveUpstashSecret("upstash_redis_token", client),
  ]);
  return { url, token };
}

export async function resolveQStashSigningKeys(
  client?: OptionalProviderPrismaClient,
): Promise<{ current: string | null; next: string | null }> {
  const [current, next] = await Promise.all([
    resolveUpstashSecret("qstash_current_signing_key", client),
    resolveUpstashSecret("qstash_next_signing_key", client),
  ]);
  return { current, next };
}

export async function resolveTelegramConfig(
  client?: OptionalProviderPrismaClient,
): Promise<{
  botToken: string | null;
  chatId: string | null;
  webhookSecret: string | null;
}> {
  const [botToken, chatId, webhookSecret] = await Promise.all([
    resolveTelegramSecret("telegram_bot", client),
    resolveTelegramSecret("telegram_chat", client),
    resolveTelegramSecret("telegram_webhook", client),
  ]);

  return { botToken, chatId, webhookSecret };
}

/**
 * Returns sanitized status for all 4 AI providers without returning ciphertext or full keys.
 */
export async function getProviderKeyStatus(
  client?: ProviderPrismaClient,
): Promise<ProviderKeyStatus[]> {
  const rows = await loadSecretMetadataRows(client);

  const rowMap = new Map(rows.map((r) => [r.provider, r]));

  const results: ProviderKeyStatus[] = [];

  for (const provider of AI_PROVIDERS) {
    const dbRow = rowMap.get(provider);
    const envVarName = PROVIDER_ENV_MAP[provider];
    const envVal = envVarName ? process.env[envVarName]?.trim() : undefined;

    let source: KeySource = "missing";
    let lastFour: string | null = null;
    let updatedAt: Date | null = null;

    if (dbRow && dbRow.lastFour) {
      source = "database";
      lastFour = dbRow.lastFour;
      updatedAt = dbRow.updatedAt;
    } else if (envVal) {
      source = "environment";
      lastFour = getLastFour(envVal);
      updatedAt = null;
    }

    results.push({
      provider,
      name: PROVIDER_LABELS[provider].name,
      description: PROVIDER_LABELS[provider].description,
      source,
      lastFour,
      updatedAt,
    });
  }

  return results;
}

function buildMaskedStatus(
  kind: "telegram_bot" | "telegram_webhook",
  rowMap: Map<
    string,
    { provider: string; lastFour: string | null; updatedAt: Date | null }
  >,
): MaskedTelegramSecretStatus {
  const dbRow = rowMap.get(kind);
  const envVarName = TELEGRAM_ENV_MAP[kind];
  const envVal = process.env[envVarName]?.trim();

  let source: KeySource = "missing";
  let lastFour: string | null = null;
  let updatedAt: Date | null = null;

  if (dbRow && dbRow.lastFour) {
    source = "database";
    lastFour = dbRow.lastFour;
    updatedAt = dbRow.updatedAt;
  } else if (envVal) {
    source = "environment";
    lastFour = getLastFour(envVal);
    updatedAt = null;
  }

  return {
    kind,
    name: TELEGRAM_LABELS[kind].name,
    description: TELEGRAM_LABELS[kind].description,
    source,
    lastFour,
    updatedAt,
  };
}

/**
 * Returns sanitized Telegram configuration status for /admin/settings.
 * Bot token and webhook secret expose only `source` and `lastFour`.
 * Chat ID returns the full decrypted allowlist number so the admin can confirm it.
 */
export async function getTelegramSettingsStatus(
  client?: ProviderPrismaClient,
): Promise<TelegramSettingsStatus> {
  const [rows, resolvedChat] = await Promise.all([
    loadSecretMetadataRows(client),
    resolveStoredSecret(
      "telegram_chat",
      TELEGRAM_ENV_MAP.telegram_chat,
      client,
    ),
  ]);

  const rowMap = new Map(rows.map((r) => [r.provider, r]));
  const chatRow = rowMap.get("telegram_chat");

  return {
    botToken: buildMaskedStatus("telegram_bot", rowMap),
    chatId: {
      kind: "telegram_chat",
      name: TELEGRAM_LABELS.telegram_chat.name,
      description: TELEGRAM_LABELS.telegram_chat.description,
      source: resolvedChat.source,
      lastFour: resolvedChat.value ? getLastFour(resolvedChat.value) : null,
      chatId: resolvedChat.value,
      updatedAt:
        resolvedChat.source === "database"
          ? (chatRow?.updatedAt ?? null)
          : null,
    },
    webhookSecret: buildMaskedStatus("telegram_webhook", rowMap),
  };
}

function buildUpstashSecretStatus(
  kind: UpstashSecretKind,
  rowMap: Map<
    string,
    { provider: string; lastFour: string | null; updatedAt: Date | null }
  >,
): UpstashSecretStatus {
  const dbRow = rowMap.get(kind);
  const envVarName = UPSTASH_ENV_MAP[kind];
  const envVal = envVarName ? process.env[envVarName]?.trim() : undefined;

  let source: KeySource = "missing";
  let lastFour: string | null = null;
  let updatedAt: Date | null = null;

  if (dbRow && dbRow.lastFour) {
    source = "database";
    lastFour = dbRow.lastFour;
    updatedAt = dbRow.updatedAt;
  } else if (envVal) {
    source = "environment";
    lastFour = getLastFour(envVal);
    updatedAt = null;
  }

  return {
    kind,
    name: UPSTASH_LABELS[kind].name,
    description: UPSTASH_LABELS[kind].description,
    source,
    lastFour,
    updatedAt,
  };
}

/**
 * Returns sanitized Upstash Redis and QStash credential status for /admin/settings.
 */
export async function getUpstashSettingsStatus(
  client?: ProviderPrismaClient,
): Promise<UpstashSettingsStatus> {
  const rows = await loadSecretMetadataRows(client);

  const rowMap = new Map(rows.map((r) => [r.provider, r]));

  const status = {} as UpstashSettingsStatus;
  for (const kind of UPSTASH_SECRET_KINDS) {
    status[kind] = buildUpstashSecretStatus(kind, rowMap);
  }
  return status;
}

async function saveEncryptedSecret<T extends StoredSecretKey>(
  key: T,
  plainValue: string,
): Promise<{ success: boolean; provider: T; lastFour: string }> {
  const trimmed = plainValue.trim();
  if (!trimmed) {
    throw new Error("Secret value cannot be empty.");
  }

  const encrypted = encryptSecret(trimmed);
  const prisma = getPrisma();

  await prisma.providerSecret.upsert({
    where: { tenantId_provider: { tenantId: "default", provider: key } },
    update: {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
      updatedAt: new Date(),
    },
    create: {
      provider: key,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
    },
  });

  clearProviderSecretCaches();
  // Dynamic imports avoid static cycles because circuit-breaker and service-health import this module.
  await Promise.allSettled([
    import("./hot-cache").then((m) => m.invalidateKeysHotCache()),
    import("./circuit-breaker").then((m) => m.clearUpstashRedisClientCache()),
    import("./service-health").then((m) => m.clearServiceHealthCache()),
  ]);

  return {
    success: true,
    provider: key,
    lastFour: encrypted.lastFour,
  };
}

async function clearEncryptedSecret<T extends StoredSecretKey>(
  key: T,
): Promise<{ success: boolean; provider: T }> {
  const prisma = getPrisma();

  await prisma.providerSecret.deleteMany({
    where: { provider: key },
  });

  clearProviderSecretCaches();
  await Promise.allSettled([
    import("./hot-cache").then((m) => m.invalidateKeysHotCache()),
    import("./circuit-breaker").then((m) => m.clearUpstashRedisClientCache()),
    import("./service-health").then((m) => m.clearServiceHealthCache()),
  ]);

  return {
    success: true,
    provider: key,
  };
}

/**
 * Encrypts and saves or replaces an AI provider API key in the database.
 */
export async function saveProviderSecret(
  provider: AiProvider,
  apiKey: string,
): Promise<{ success: boolean; provider: AiProvider; lastFour: string }> {
  return saveEncryptedSecret(provider, apiKey);
}

/**
 * Removes a stored database secret for an AI provider, restoring fallback to environment variables.
 */
export async function clearProviderSecret(
  provider: AiProvider,
): Promise<{ success: boolean; provider: AiProvider }> {
  return clearEncryptedSecret(provider);
}

/**
 * Encrypts and saves or replaces a Telegram credential in the database.
 */
export async function saveTelegramSecret(
  kind: TelegramSecretKind,
  value: string,
): Promise<{
  success: boolean;
  provider: TelegramSecretKind;
  lastFour: string;
}> {
  return saveEncryptedSecret(kind, value);
}

/**
 * Removes a stored database secret for a Telegram credential, restoring fallback to environment variables.
 */
export async function clearTelegramSecret(
  kind: TelegramSecretKind,
): Promise<{ success: boolean; provider: TelegramSecretKind }> {
  return clearEncryptedSecret(kind);
}

/**
 * Encrypts and saves or replaces an Upstash Redis or QStash credential.
 */
export async function saveUpstashSecret(
  kind: UpstashSecretKind,
  value: string,
): Promise<{
  success: boolean;
  provider: UpstashSecretKind;
  lastFour: string;
}> {
  return saveEncryptedSecret(kind, value);
}

/**
 * Removes a stored Upstash credential, restoring environment fallback when present.
 */
export async function clearUpstashSecret(
  kind: UpstashSecretKind,
): Promise<{ success: boolean; provider: UpstashSecretKind }> {
  return clearEncryptedSecret(kind);
}

/**
 * Resolves an integration API key (Murf or Firecrawl) from database first, then env fallback.
 */
export async function resolveIntegrationSecret(
  kind: IntegrationSecretKind,
  client?: OptionalProviderPrismaClient,
): Promise<string | null> {
  const resolved = await resolveStoredSecret(
    kind,
    INTEGRATION_ENV_MAP[kind],
    client,
  );
  return resolved.value;
}

/**
 * Returns sanitized status for Murf and Firecrawl keys (never exposes ciphertext or raw keys).
 */
export async function getIntegrationSettingsStatus(
  client?: ProviderPrismaClient,
): Promise<IntegrationSettingsStatus> {
  const rows = await loadSecretMetadataRows(client);

  const rowMap = new Map(rows.map((r) => [r.provider, r]));
  const status = {} as IntegrationSettingsStatus;

  for (const kind of INTEGRATION_SECRET_KINDS) {
    const dbRow = rowMap.get(kind);
    const envVal = process.env[INTEGRATION_ENV_MAP[kind]]?.trim();

    let source: KeySource = "missing";
    let lastFour: string | null = null;
    let updatedAt: Date | null = null;

    if (dbRow && dbRow.lastFour) {
      source = "database";
      lastFour = dbRow.lastFour;
      updatedAt = dbRow.updatedAt;
    } else if (envVal) {
      source = "environment";
      lastFour = getLastFour(envVal);
      updatedAt = null;
    }

    status[kind] = {
      kind,
      name: INTEGRATION_LABELS[kind].name,
      description: INTEGRATION_LABELS[kind].description,
      source,
      lastFour,
      updatedAt,
    };
  }

  return status;
}

/**
 * Encrypts and saves or replaces an integration API key (Murf or Firecrawl).
 */
export async function saveIntegrationSecret(
  kind: IntegrationSecretKind,
  apiKey: string,
): Promise<{
  success: boolean;
  provider: IntegrationSecretKind;
  lastFour: string;
}> {
  return saveEncryptedSecret(kind, apiKey);
}

/**
 * Removes a stored database integration key, restoring environment fallback when present.
 */
export async function clearIntegrationSecret(
  kind: IntegrationSecretKind,
): Promise<{ success: boolean; provider: IntegrationSecretKind }> {
  return clearEncryptedSecret(kind);
}
