/**
 * @file b2-secret-service.ts
 * @description AES-256-GCM encrypted storage & DB-then-env resolution for Backblaze B2
 *              S3-compatible credentials (`b2_endpoint`, `b2_region`, `b2_bucket`,
 *              `b2_key_id`, `b2_app_key`). Strictly isolated from `CachedProviderKeys`
 *              and LLM turn hot-cache contracts (matching `runner-token-service.ts`).
 *
 * @responsibilities
 * - Resolve B2 credentials with database precedence over environment variables.
 * - Encrypt & upsert B2 settings into `ProviderSecret`.
 * - Clear stored B2 secrets cleanly to restore env fallback.
 * - Return sanitized status metadata without exposing `b2_key_id` or `b2_app_key` plaintext.
 *
 * @dependencies
 * - @/server/crypto/provider-encryption: decryptSecret, encryptSecret
 * - @/server/db/prisma: getPrisma
 *
 * @usedBy
 * - src/server/jarvis/storage/b2-client.ts
 * - src/app/api/admin/settings/b2/route.ts
 * - src/app/admin/(dashboard)/settings/page.tsx
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";

export const B2_SECRET_KINDS = [
  "b2_endpoint",
  "b2_region",
  "b2_bucket",
  "b2_key_id",
  "b2_app_key",
] as const;

export type B2SecretKind = (typeof B2_SECRET_KINDS)[number];

export const B2_ENV_MAP: Record<B2SecretKind, string> = {
  b2_endpoint: "B2_ENDPOINT",
  b2_region: "B2_REGION",
  b2_bucket: "B2_BUCKET",
  b2_key_id: "B2_KEY_ID",
  b2_app_key: "B2_APP_KEY",
};

export const B2_SECRET_LABELS: Record<
  B2SecretKind,
  { name: string; description: string; sensitive: boolean; placeholder: string }
> = {
  b2_endpoint: {
    name: "S3 Endpoint URL",
    description:
      "HTTPS Backblaze B2 S3 endpoint (e.g. https://s3.us-west-004.backblazeb2.com).",
    sensitive: false,
    placeholder: "https://s3.us-west-004.backblazeb2.com",
  },
  b2_region: {
    name: "Region",
    description:
      "Backblaze B2 bucket region extracted from endpoint (e.g. us-west-004).",
    sensitive: false,
    placeholder: "us-west-004",
  },
  b2_bucket: {
    name: "Private Bucket Name",
    description:
      "Name of your private Backblaze B2 bucket (zero public ACLs required).",
    sensitive: false,
    placeholder: "divyesh-jarvis-vault",
  },
  b2_key_id: {
    name: "Application Key ID",
    description:
      "Backblaze B2 keyID with read/write/delete capabilities on this bucket.",
    sensitive: true,
    placeholder: "004xxxxxxxxxxxxxxxxxxxxxx",
  },
  b2_app_key: {
    name: "Application Key",
    description:
      "Backblaze B2 secret applicationKey. Encrypted at rest; masked to last 4 chars.",
    sensitive: true,
    placeholder: "K004xxxxxxxxxxxxxxxxxxxxxxxxxxxxxxx",
  },
};

export interface B2Config {
  endpoint: string;
  region: string;
  bucket: string;
  keyId: string;
  appKey: string;
}

export interface B2SecretFieldStatus {
  kind: B2SecretKind;
  name: string;
  description: string;
  sensitive: boolean;
  source: "database" | "environment" | "missing";
  lastFour: string | null;
  displayValue: string | null;
  updatedAt: Date | null;
}

export interface B2SettingsStatus {
  configured: boolean;
  fields: Record<B2SecretKind, B2SecretFieldStatus>;
}

export interface B2SecretStore {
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

export interface OptionalB2PrismaClient {
  providerSecret?: B2SecretStore;
}

function getLastFour(value: string): string {
  return value.length > 4 ? value.slice(-4) : value;
}

/**
 * Normalizes a Backblaze B2 S3 endpoint URL (HTTPS required, no trailing slash).
 */
export function normalizeB2Endpoint(raw: string): string {
  const trimmed = raw.trim().replace(/\/+$/, "");
  if (!trimmed) return "";
  if (!/^https:\/\//i.test(trimmed)) {
    throw new Error("B2 endpoint must be a valid https:// URL.");
  }
  return trimmed;
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

/**
 * Resolves all 5 B2 fields (DB encrypted secret -> .env fallback).
 * Returns `null` when any required field is missing.
 */
export async function resolveB2Config(
  prismaOverride?: OptionalB2PrismaClient | null,
): Promise<B2Config | null> {
  const resolved: Record<B2SecretKind, string | null> = {
    b2_endpoint: process.env[B2_ENV_MAP.b2_endpoint]?.trim() || null,
    b2_region: process.env[B2_ENV_MAP.b2_region]?.trim() || null,
    b2_bucket: process.env[B2_ENV_MAP.b2_bucket]?.trim() || null,
    b2_key_id: process.env[B2_ENV_MAP.b2_key_id]?.trim() || null,
    b2_app_key: process.env[B2_ENV_MAP.b2_app_key]?.trim() || null,
  };

  const skipDefaultDb =
    prismaOverride === null ||
    (prismaOverride === undefined &&
      isTestRuntime() &&
      !process.env.DATABASE_URL);

  if (!skipDefaultDb) {
    try {
      const prisma = (prismaOverride ??
        getPrisma()) as unknown as OptionalB2PrismaClient;
      if (prisma?.providerSecret?.findMany) {
        const rows = await prisma.providerSecret.findMany({
          where: { provider: { in: [...B2_SECRET_KINDS] } },
          select: {
            provider: true,
            ciphertext: true,
            iv: true,
            authTag: true,
          },
        });

        for (const row of rows) {
          if (!B2_SECRET_KINDS.includes(row.provider as B2SecretKind)) continue;
          if (!row.ciphertext || !row.iv || !row.authTag) continue;
          try {
            const plain = decryptSecret({
              ciphertext: row.ciphertext,
              iv: row.iv,
              authTag: row.authTag,
            }).trim();
            if (plain) {
              resolved[row.provider as B2SecretKind] = plain;
            }
          } catch {
            // Keep env fallback on decryption failure
          }
        }
      }
    } catch {
      // Keep env fallback when DB pool is unavailable
    }
  }

  const endpoint = resolved.b2_endpoint?.replace(/\/+$/, "") || "";
  const region = resolved.b2_region || "";
  const bucket = resolved.b2_bucket || "";
  const keyId = resolved.b2_key_id || "";
  const appKey = resolved.b2_app_key || "";

  if (!endpoint || !region || !bucket || !keyId || !appKey) {
    return null;
  }

  return { endpoint, region, bucket, keyId, appKey };
}

/**
 * Returns sanitized B2 status for /admin/settings without exposing keyId or appKey plaintext.
 */
export async function getB2SettingsStatus(
  prismaOverride?: OptionalB2PrismaClient,
): Promise<B2SettingsStatus> {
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

  try {
    const prisma = (prismaOverride ??
      getPrisma()) as unknown as OptionalB2PrismaClient;
    if (prisma?.providerSecret?.findMany) {
      const rows = await prisma.providerSecret.findMany({
        where: { provider: { in: [...B2_SECRET_KINDS] } },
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

  const fields = {} as Record<B2SecretKind, B2SecretFieldStatus>;
  let configuredCount = 0;

  for (const kind of B2_SECRET_KINDS) {
    const meta = B2_SECRET_LABELS[kind];
    const dbRow = rowMap.get(kind);
    const envVal = process.env[B2_ENV_MAP[kind]]?.trim() || null;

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

    if (source !== "missing") {
      configuredCount += 1;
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

  return {
    configured: configuredCount === B2_SECRET_KINDS.length,
    fields,
  };
}

/**
 * Encrypts and upserts one or more B2 credential fields into `ProviderSecret`.
 */
export async function saveB2Credentials(
  input: Partial<Record<B2SecretKind, string>>,
  prismaOverride?: OptionalB2PrismaClient,
): Promise<B2SettingsStatus> {
  const prisma = (prismaOverride ??
    getPrisma()) as unknown as OptionalB2PrismaClient;
  if (!prisma?.providerSecret?.upsert) {
    throw new Error("ProviderSecret storage is unavailable.");
  }

  const entriesToSave: Array<{ kind: B2SecretKind; value: string }> = [];

  for (const kind of B2_SECRET_KINDS) {
    const raw = input[kind];
    if (typeof raw !== "string") continue;
    const trimmed = raw.trim();
    if (!trimmed) continue;

    const normalized =
      kind === "b2_endpoint" ? normalizeB2Endpoint(trimmed) : trimmed;
    entriesToSave.push({ kind, value: normalized });
  }

  if (entriesToSave.length === 0) {
    throw new Error("Provide at least one Backblaze B2 credential value.");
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

  return getB2SettingsStatus(prismaOverride);
}

/**
 * Deletes stored database B2 secrets (either one field or all 5) restoring env fallback.
 */
export async function clearB2Credentials(
  kind?: B2SecretKind,
  prismaOverride?: OptionalB2PrismaClient,
): Promise<B2SettingsStatus> {
  const prisma = (prismaOverride ??
    getPrisma()) as unknown as OptionalB2PrismaClient;
  if (prisma?.providerSecret?.deleteMany) {
    await prisma.providerSecret.deleteMany({
      where: {
        provider: {
          in: kind ? [kind] : [...B2_SECRET_KINDS],
        },
      },
    });
  }
  return getB2SettingsStatus(prismaOverride);
}
