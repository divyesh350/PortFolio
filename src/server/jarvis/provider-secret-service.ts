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

export type StoredSecretKey = AiProvider | TelegramSecretKind;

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
    where: { provider: string };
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

function getLastFour(value: string): string {
  return value.length > 4 ? value.slice(-4) : value;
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
  const prisma = client === undefined ? getPrisma() : client;

  if (prisma.providerSecret) {
    try {
      const row = await prisma.providerSecret.findUnique({
        where: { provider: key },
      });

      if (row && row.ciphertext && row.iv && row.authTag) {
        const decrypted = decryptSecret({
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.authTag,
        });
        if (decrypted) {
          return { value: decrypted, source: "database" };
        }
      }
    } catch (err) {
      console.warn(
        `[ProviderSecretService] Decryption failed for secret "${key}", falling back to env:`,
        err,
      );
    }
  }

  const envVal = envVarName ? process.env[envVarName]?.trim() : undefined;
  if (envVal) {
    return { value: envVal, source: "environment" };
  }

  return { value: null, source: "missing" };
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
  const prisma = client ?? getPrisma();

  const rows = await prisma.providerSecret.findMany({
    select: {
      provider: true,
      lastFour: true,
      updatedAt: true,
    },
  });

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
  const prisma = client ?? getPrisma();

  const [rows, resolvedChat] = await Promise.all([
    prisma.providerSecret.findMany({
      select: {
        provider: true,
        lastFour: true,
        updatedAt: true,
      },
    }),
    resolveStoredSecret(
      "telegram_chat",
      TELEGRAM_ENV_MAP.telegram_chat,
      prisma,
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
    where: { provider: key },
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
