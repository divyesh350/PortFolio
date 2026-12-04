/**
 * @file places-secret-service.ts
 * @description AES-256-GCM storage for the Google Places API (New) key.
 *              Separate from the AI provider counter. Status never returns the key.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";

export const GOOGLE_PLACES_API_KEY_KIND = "google_places_api_key";
const ENV_KEY = "GOOGLE_PLACES_API_KEY";

interface SecretRow {
  provider: string;
  ciphertext?: string | null;
  iv?: string | null;
  authTag?: string | null;
  lastFour?: string | null;
  updatedAt?: Date | null;
}

interface SecretPrisma {
  providerSecret?: {
    findMany(args: unknown): Promise<SecretRow[]>;
    upsert(args: unknown): Promise<unknown>;
    delete(args: unknown): Promise<unknown>;
  };
}

export interface PlacesKeyStatus {
  source: "database" | "environment" | "missing";
  lastFour: string | null;
  updatedAt: Date | null;
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

async function readRow(
  prismaOverride?: SecretPrisma | null,
): Promise<SecretRow | null> {
  const skip =
    prismaOverride === null ||
    (prismaOverride === undefined &&
      isTestRuntime() &&
      !process.env.DATABASE_URL);
  if (skip) return null;
  try {
    const prisma = (prismaOverride ?? getPrisma()) as SecretPrisma;
    const rows = await prisma.providerSecret?.findMany({
      where: { provider: GOOGLE_PLACES_API_KEY_KIND },
    });
    return rows?.[0] ?? null;
  } catch {
    return null;
  }
}

export async function resolvePlacesApiKey(
  prismaOverride?: SecretPrisma | null,
): Promise<string | null> {
  const envValue = process.env[ENV_KEY]?.trim() || null;
  const row = await readRow(prismaOverride);
  if (row?.ciphertext && row.iv && row.authTag) {
    try {
      const plain = decryptSecret({
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.authTag,
      }).trim();
      if (plain) return plain;
    } catch {
      return envValue;
    }
  }
  return envValue;
}

export async function getPlacesKeyStatus(
  prismaOverride?: SecretPrisma | null,
): Promise<PlacesKeyStatus> {
  const row = await readRow(prismaOverride);
  if (row?.lastFour) {
    return {
      source: "database",
      lastFour: row.lastFour,
      updatedAt: row.updatedAt ?? null,
    };
  }
  const envValue = process.env[ENV_KEY]?.trim();
  if (envValue) {
    return {
      source: "environment",
      lastFour: envValue.slice(-4),
      updatedAt: null,
    };
  }
  return { source: "missing", lastFour: null, updatedAt: null };
}

export async function savePlacesApiKey(
  value: string,
  prismaOverride?: SecretPrisma | null,
): Promise<void> {
  const prisma = (prismaOverride ?? getPrisma()) as SecretPrisma;
  if (!prisma.providerSecret?.upsert) {
    throw new Error("ProviderSecret storage is unavailable.");
  }
  const trimmed = value.trim();
  if (trimmed.length < 8) throw new Error("Places API key is too short.");
  const encrypted = encryptSecret(trimmed);
  await prisma.providerSecret.upsert({
    where: { provider: GOOGLE_PLACES_API_KEY_KIND },
    update: {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
      updatedAt: new Date(),
    },
    create: {
      provider: GOOGLE_PLACES_API_KEY_KIND,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
    },
  });
}

export async function clearPlacesApiKey(
  prismaOverride?: SecretPrisma | null,
): Promise<void> {
  const prisma = (prismaOverride ?? getPrisma()) as SecretPrisma;
  await prisma.providerSecret
    ?.delete({ where: { provider: GOOGLE_PLACES_API_KEY_KIND } })
    .catch(() => undefined);
}
