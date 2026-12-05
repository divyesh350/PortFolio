/**
 * @file provider-secret-helpers.ts
 * @description Shared encrypted `ProviderSecret` persistence helpers for browser providers
 *              (Kernel, Anchor) using AES-256-GCM. Strictly isolated from `AI_PROVIDERS`,
 *              `HOT_KEY_NAMES`, and `CachedProviderKeys`.
 *
 * @responsibilities
 * - Read, encrypt/upsert, mask (`•••• •••• •••• lastFour`), and clear single provider secrets.
 *
 * @dependencies
 * - @/server/crypto/provider-encryption: encryptSecret, decryptSecret
 * - @/server/db/prisma: getPrisma
 * - @/server/jarvis/provider-secret-service: KeySource
 *
 * @usedBy
 * - src/server/jarvis/browser/kernel-secret-service.ts
 * - src/server/jarvis/browser/anchor-secret-service.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";
import type { KeySource } from "../provider-secret-service";

export interface BrowserSecretPrismaClient {
  providerSecret: {
    findUnique(args: { where: { provider: string } }): Promise<{
      provider: string;
      ciphertext: string;
      iv: string;
      authTag: string;
      lastFour: string;
      updatedAt: Date;
    } | null>;
    upsert(args: unknown): Promise<{
      provider: string;
      lastFour: string;
      updatedAt: Date;
    }>;
    deleteMany(args: {
      where: { provider: string };
    }): Promise<{ count: number }>;
  };
}

export interface BrowserKeyStatusView {
  configured: boolean;
  source: KeySource;
  lastFour: string | null;
  updatedAt: string | null;
}

export async function resolveBrowserProviderSecret(
  kind: string,
  envVarName: string,
  client?: BrowserSecretPrismaClient,
): Promise<{
  value: string | null;
  source: KeySource;
  lastFour: string | null;
  updatedAt: Date | null;
}> {
  const prisma =
    client ?? (getPrisma() as unknown as BrowserSecretPrismaClient);
  try {
    const row = await prisma.providerSecret.findUnique({
      where: { provider: kind },
    });
    if (row) {
      const value = decryptSecret({
        ciphertext: row.ciphertext,
        iv: row.iv,
        authTag: row.authTag,
      });
      if (value) {
        return {
          value,
          source: "database",
          lastFour: row.lastFour,
          updatedAt: row.updatedAt,
        };
      }
    }
  } catch {
    // Fall back to environment variable when DB is unavailable
  }

  const envVal = process.env[envVarName]?.trim();
  if (envVal) {
    return {
      value: envVal,
      source: "environment",
      lastFour: envVal.slice(-4),
      updatedAt: null,
    };
  }

  return {
    value: null,
    source: "missing",
    lastFour: null,
    updatedAt: null,
  };
}

export async function saveBrowserProviderSecret(
  kind: string,
  rawSecret: string,
  client?: BrowserSecretPrismaClient,
): Promise<{ lastFour: string; updatedAt: Date }> {
  const clean = rawSecret.trim();
  if (clean.length < 8) {
    throw new Error("API key must be at least 8 characters.");
  }

  const encrypted = encryptSecret(clean);
  const prisma =
    client ?? (getPrisma() as unknown as BrowserSecretPrismaClient);
  const saved = await prisma.providerSecret.upsert({
    where: { provider: kind },
    create: {
      provider: kind,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
    },
    update: {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
    },
  });

  return {
    lastFour: saved.lastFour,
    updatedAt: saved.updatedAt,
  };
}

export async function clearBrowserProviderSecret(
  kind: string,
  client?: BrowserSecretPrismaClient,
): Promise<boolean> {
  const prisma =
    client ?? (getPrisma() as unknown as BrowserSecretPrismaClient);
  const res = await prisma.providerSecret.deleteMany({
    where: { provider: kind },
  });
  return res.count > 0;
}
