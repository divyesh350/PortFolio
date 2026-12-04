/**
 * @file browserless-secret-service.ts
 * @description AES-256-GCM storage for the Browserless token and optional proxy.
 *              Kept out of the AI key counter and the hot key cache. Admin status
 *              returns last-four only. The Test call uses HTTP, never Playwright.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";
import {
  BROWSERLESS_REGIONS,
  DEFAULT_BROWSERLESS_REGION,
  type BrowserlessRegion,
} from "./constants";

export const BROWSERLESS_TOKEN_KIND = "browserless_token";
export const BROWSERLESS_PROXY_KIND = "browserless_proxy";

const ENV_TOKEN = "BROWSERLESS_TOKEN";
const ENV_PROXY = "BROWSERLESS_PROXY_URL";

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

export interface BrowserlessFieldStatus {
  source: "database" | "environment" | "missing";
  lastFour: string | null;
  updatedAt: Date | null;
}

export interface BrowserlessKeyStatus {
  configured: boolean;
  token: BrowserlessFieldStatus;
  proxy: BrowserlessFieldStatus;
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

export function normalizeBrowserlessRegion(raw: unknown): BrowserlessRegion {
  const value = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  return BROWSERLESS_REGIONS.includes(value as BrowserlessRegion)
    ? (value as BrowserlessRegion)
    : DEFAULT_BROWSERLESS_REGION;
}

function lastFourOf(value: string): string {
  const trimmed = value.trim();
  return trimmed.slice(-4);
}

async function readRows(
  prismaOverride?: SecretPrisma | null,
): Promise<SecretRow[]> {
  const skip =
    prismaOverride === null ||
    (prismaOverride === undefined &&
      isTestRuntime() &&
      !process.env.DATABASE_URL);
  if (skip) return [];
  try {
    const prisma = (prismaOverride ?? getPrisma()) as SecretPrisma;
    if (!prisma.providerSecret?.findMany) return [];
    return await prisma.providerSecret.findMany({
      where: {
        provider: { in: [BROWSERLESS_TOKEN_KIND, BROWSERLESS_PROXY_KIND] },
      },
    });
  } catch {
    return [];
  }
}

async function resolveKind(
  kind: typeof BROWSERLESS_TOKEN_KIND | typeof BROWSERLESS_PROXY_KIND,
  envName: string,
  prismaOverride?: SecretPrisma | null,
): Promise<string | null> {
  const envValue = process.env[envName]?.trim() || null;
  const rows = await readRows(prismaOverride);
  const row = rows.find((item) => item.provider === kind);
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

export async function resolveBrowserlessToken(
  prismaOverride?: SecretPrisma | null,
): Promise<string | null> {
  return resolveKind(BROWSERLESS_TOKEN_KIND, ENV_TOKEN, prismaOverride);
}

export async function resolveBrowserlessProxy(
  prismaOverride?: SecretPrisma | null,
): Promise<string | null> {
  return resolveKind(BROWSERLESS_PROXY_KIND, ENV_PROXY, prismaOverride);
}

export async function getBrowserlessKeyStatus(
  prismaOverride?: SecretPrisma | null,
): Promise<BrowserlessKeyStatus> {
  const rows = await readRows(prismaOverride);
  const token = fieldStatus(
    rows,
    BROWSERLESS_TOKEN_KIND,
    process.env[ENV_TOKEN],
  );
  const proxy = fieldStatus(
    rows,
    BROWSERLESS_PROXY_KIND,
    process.env[ENV_PROXY],
  );
  return { configured: token.source !== "missing", token, proxy };
}

function fieldStatus(
  rows: SecretRow[],
  kind: string,
  envValue: string | undefined,
): BrowserlessFieldStatus {
  const row = rows.find((item) => item.provider === kind);
  if (row?.lastFour) {
    return {
      source: "database",
      lastFour: row.lastFour,
      updatedAt: row.updatedAt ?? null,
    };
  }
  const trimmed = envValue?.trim();
  if (trimmed) {
    return {
      source: "environment",
      lastFour: lastFourOf(trimmed),
      updatedAt: null,
    };
  }
  return { source: "missing", lastFour: null, updatedAt: null };
}

export function assertProxyUrl(raw: string): string {
  let parsed: URL;
  try {
    parsed = new URL(raw.trim());
  } catch {
    throw new Error("Proxy must be an http(s) URL.");
  }
  if (parsed.protocol !== "https:" && parsed.protocol !== "http:") {
    throw new Error("Proxy must be an http(s) URL.");
  }
  return parsed.toString();
}

export async function saveBrowserlessSecret(
  kind: typeof BROWSERLESS_TOKEN_KIND | typeof BROWSERLESS_PROXY_KIND,
  value: string,
  prismaOverride?: SecretPrisma | null,
): Promise<void> {
  const prisma = (prismaOverride ?? getPrisma()) as SecretPrisma;
  if (!prisma.providerSecret?.upsert) {
    throw new Error("ProviderSecret storage is unavailable.");
  }
  const trimmed = value.trim();
  if (trimmed.length < 8) throw new Error("That secret is too short.");
  const stored =
    kind === BROWSERLESS_PROXY_KIND ? assertProxyUrl(trimmed) : trimmed;
  const encrypted = encryptSecret(stored);
  await prisma.providerSecret.upsert({
    where: { provider: kind },
    update: {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
      updatedAt: new Date(),
    },
    create: {
      provider: kind,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour: encrypted.lastFour,
    },
  });
}

export async function clearBrowserlessSecret(
  kind: typeof BROWSERLESS_TOKEN_KIND | typeof BROWSERLESS_PROXY_KIND,
  prismaOverride?: SecretPrisma | null,
): Promise<void> {
  const prisma = (prismaOverride ?? getPrisma()) as SecretPrisma;
  await prisma.providerSecret
    ?.delete({ where: { provider: kind } })
    .catch(() => undefined);
}

export interface BrowserlessTestResult {
  ok: boolean;
  status: number;
  detail: string;
}

/**
 * Opens about:blank through the Browserless REST API (~1 unit) and closes it.
 * A failed token is not marked verified. Playwright is intentionally not imported.
 */
export async function testBrowserlessToken(input: {
  token: string;
  region: BrowserlessRegion;
  fetchImpl?: typeof fetch;
}): Promise<BrowserlessTestResult> {
  const token = input.token.trim();
  if (!token) {
    return { ok: false, status: 0, detail: "Save a Browserless token first." };
  }
  const region = normalizeBrowserlessRegion(input.region);
  const fetchImpl = input.fetchImpl ?? fetch;
  const endpoint = new URL(
    `https://production-${region}.browserless.io/content`,
  );
  endpoint.searchParams.set("token", token);
  try {
    const response = await fetchImpl(endpoint.toString(), {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ url: "about:blank" }),
      signal: AbortSignal.timeout(20_000),
    });
    if (!response.ok) {
      return {
        ok: false,
        status: response.status,
        detail: `Browserless rejected the token (HTTP ${response.status}). Nothing was marked verified.`,
      };
    }
    return {
      ok: true,
      status: response.status,
      detail: `Connected in ${region} and closed about:blank.`,
    };
  } catch {
    return {
      ok: false,
      status: 0,
      detail: "Browserless did not respond. Nothing was marked verified.",
    };
  }
}
