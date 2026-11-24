/**
 * @file provider-secret-service.ts
 * @description Service layer for AI provider API key resolution, secure AES-256-GCM storage,
 *              and admin settings status queries. Resolves database secret first, then falls back to env.
 *
 * @responsibilities
 * - Resolve API key for LLM and embedding pipelines (Database -> Environment -> null).
 * - Encrypt and upsert API keys into ProviderSecret database model.
 * - Clear database keys to restore environment fallback.
 * - Return sanitized provider status (source, lastFour, updatedAt) without exposing secret or ciphertext.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Database client
 * - src/server/crypto/provider-encryption.ts: AES-256-GCM encryption/decryption
 *
 * @usedBy
 * - src/server/jarvis/llm-router.ts
 * - src/server/jarvis/embedding.ts
 * - src/server/jarvis/voice-service.ts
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

export const AI_PROVIDERS = ["groq", "gemini", "openrouter"] as const;
export type AiProvider = (typeof AI_PROVIDERS)[number];

export const PROVIDER_ENV_MAP: Record<AiProvider, string> = {
  groq: "GROQ_API_KEY",
  gemini: "GEMINI_API_KEY",
  openrouter: "OPENROUTER_API_KEY",
};

export const PROVIDER_LABELS: Record<
  AiProvider,
  { name: string; description: string }
> = {
  groq: {
    name: "Groq",
    description:
      "Fast-tier completions (Llama 3.3 70B) & Whisper Large v3 Turbo voice notes",
  },
  gemini: {
    name: "Google Gemini",
    description:
      "Reasoning-tier co-pilot & 768-dim semantic memory embeddings (gemini-embedding-2)",
  },
  openrouter: {
    name: "OpenRouter",
    description: "Third-tier fallback proxy for high-availability continuity",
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

export interface ProviderKeyStatus {
  provider: AiProvider;
  name: string;
  description: string;
  source: KeySource;
  lastFour: string | null;
  updatedAt: Date | null;
}

/**
 * Resolves an active API key for a specified AI provider.
 * Evaluation Order: Database encrypted secret -> Environment variable -> null.
 */
export async function resolveProviderKey(
  provider: AiProvider,
  client?: ProviderPrismaClient,
): Promise<string | null> {
  const prisma = client ?? getPrisma();

  // 1. Check Database Secret
  try {
    const row = await prisma.providerSecret.findUnique({
      where: { provider },
    });

    if (row && row.ciphertext && row.iv && row.authTag) {
      const decrypted = decryptSecret({
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.authTag,
      });
      if (decrypted) {
        return decrypted;
      }
    }
  } catch (err) {
    console.warn(
      `[ProviderSecretService] Decryption failed for provider "${provider}", falling back to env:`,
      err,
    );
  }

  // 2. Check Environment Variable Fallback
  const envVarName = PROVIDER_ENV_MAP[provider];
  const envVal = envVarName ? process.env[envVarName]?.trim() : undefined;
  if (envVal) {
    return envVal;
  }

  return null;
}

/**
 * Returns sanitized status for all 3 AI providers without returning ciphertext or full keys.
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

  const rowMap = new Map(rows.map((r) => [r.provider as AiProvider, r]));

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
      lastFour = envVal.length > 4 ? envVal.slice(-4) : envVal;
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

/**
 * Encrypts and saves or replaces an AI provider API key in the database.
 */
export async function saveProviderSecret(
  provider: AiProvider,
  apiKey: string,
): Promise<{ success: boolean; provider: AiProvider; lastFour: string }> {
  const trimmed = apiKey.trim();
  if (!trimmed) {
    throw new Error("API key cannot be empty.");
  }

  const encrypted = encryptSecret(trimmed);
  const prisma = getPrisma();

  await prisma.providerSecret.upsert({
    where: { provider },
    update: {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
      updatedAt: new Date(),
    },
    create: {
      provider,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
    },
  });

  return {
    success: true,
    provider,
    lastFour: encrypted.lastFour,
  };
}

/**
 * Removes a stored database secret for a provider, restoring fallback to environment variables.
 */
export async function clearProviderSecret(
  provider: AiProvider,
): Promise<{ success: boolean; provider: AiProvider }> {
  const prisma = getPrisma();

  await prisma.providerSecret.deleteMany({
    where: { provider },
  });

  return {
    success: true,
    provider,
  };
}
