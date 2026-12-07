/**
 * @file google-auth.ts
 * @description Lightweight Google OAuth2 + Workspace credential manager for JARVIS v8.
 *              Uses native `fetch` + `jose` (zero `googleapis` package bloat) so Vercel
 *              serverless bundle size stays well under 250 MB.
 *              Encrypts `google_client_id`, `google_client_secret`, and `google_refresh_token`
 *              in `ProviderSecret` via AES-256-GCM (excluded from `AI_PROVIDERS`).
 *              Enforces hard scope & URL guardrails blocking `gmail.send` / `/messages/send`.
 *
 * @responsibilities
 * - Encrypt, resolve (DB -> env fallback), and mask Google OAuth2 credentials.
 * - Generate and verify signed CSRF `state` tokens via `jose` + `AUTH_SECRET`.
 * - Exchange OAuth2 authorization codes for refresh tokens + userinfo email.
 * - Cache short-lived Google OAuth2 access tokens in Upstash Redis (`jarvis:google:access-token:v1`, 3000s TTL).
 * - Enforce security policy forbidding `gmail.send` scope and `/messages/send` endpoints.
 *
 * @dependencies
 * - jose: SignJWT, jwtVerify
 * - node:crypto: randomBytes
 * - @/server/crypto/provider-encryption: encryptSecret, decryptSecret
 * - @/server/db/prisma: getPrisma
 * - ../circuit-breaker: getUpstashRedisClient
 * - ../hot-cache: HotCacheRedisClient
 * - ../voice-settings-repository: getJarvisSettings, updateGoogleWorkspaceSettings
 *
 * @usedBy
 * - src/server/jarvis/google/calendar-service.ts
 * - src/server/jarvis/google/gmail-service.ts
 * - src/app/api/admin/settings/google/**
 * - tests/jarvis-v8-m3.test.ts
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import crypto from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "../circuit-breaker";
import type { HotCacheRedisClient } from "../hot-cache";
import {
  getJarvisSettings,
  updateGoogleWorkspaceSettings,
  type OptionalJarvisSettingsPrismaClient,
} from "../voice-settings-repository";

export const GOOGLE_SECRET_KINDS = [
  "google_client_id",
  "google_client_secret",
  "google_refresh_token",
] as const;

export type GoogleSecretKind = (typeof GOOGLE_SECRET_KINDS)[number];

export const GOOGLE_ENV_MAP: Record<GoogleSecretKind, string> = {
  google_client_id: "GOOGLE_CLIENT_ID",
  google_client_secret: "GOOGLE_CLIENT_SECRET",
  google_refresh_token: "GOOGLE_REFRESH_TOKEN",
};

export const GOOGLE_WORKSPACE_ALLOWED_SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/drive.file",
  "https://www.googleapis.com/auth/drive.readonly",
  "https://www.googleapis.com/auth/documents",
  "https://www.googleapis.com/auth/spreadsheets",
  "https://www.googleapis.com/auth/presentations",
  "https://www.googleapis.com/auth/contacts.readonly",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/userinfo.email",
] as const;

export const GOOGLE_PLACES_TEXT_SEARCH_SCOPE =
  "https://www.googleapis.com/auth/maps-platform.places.textsearch";

export function googleConsentScopes(includePlaces: boolean): string[] {
  const scopes: string[] = [...GOOGLE_WORKSPACE_ALLOWED_SCOPES];
  if (includePlaces) scopes.push(GOOGLE_PLACES_TEXT_SEARCH_SCOPE);
  return scopes;
}

export const GOOGLE_FORBIDDEN_SCOPES = [
  "https://www.googleapis.com/auth/gmail.send",
  "https://mail.google.com/",
] as const;

export const GOOGLE_ACCESS_TOKEN_CACHE_KEY = "jarvis:google:access-token:v1";
export const GOOGLE_ACCESS_TOKEN_TTL_SECONDS = 3000;

export class GoogleAuthError extends Error {
  constructor(
    message: string,
    public readonly code:
      | "missing_credentials"
      | "not_connected"
      | "invalid_grant"
      | "forbidden_scope_or_endpoint"
      | "oauth_failed" = "oauth_failed",
  ) {
    super(message);
    this.name = "GoogleAuthError";
  }
}

export interface GoogleSecretPrismaClient {
  providerSecret: {
    findMany(args: {
      where: { provider: { in: string[] } };
      select: {
        provider: boolean;
        ciphertext: boolean;
        iv: boolean;
        authTag: boolean;
        lastFour: boolean;
        updatedAt: boolean;
      };
    }): Promise<
      Array<{
        provider: string;
        ciphertext: string;
        iv: string;
        authTag: string;
        lastFour: string;
        updatedAt: Date;
      }>
    >;
    upsert(args: {
      where: { provider: string };
      update: {
        ciphertext: string;
        iv: string;
        authTag: string;
        lastFour: string;
      };
      create: {
        provider: string;
        ciphertext: string;
        iv: string;
        authTag: string;
        lastFour: string;
      };
    }): Promise<unknown>;
    deleteMany(args: {
      where: { provider: { in: string[] } };
    }): Promise<{ count: number }>;
  };
}

export type OptionalGooglePrismaClient = Partial<GoogleSecretPrismaClient> &
  OptionalJarvisSettingsPrismaClient;

export type GoogleRedisClient = HotCacheRedisClient & {
  del?: (...keys: string[]) => Promise<unknown>;
};

export interface GoogleWorkspaceCredentials {
  clientId: string;
  clientSecret: string;
  refreshToken: string | null;
}

export interface GoogleWorkspaceStatus {
  connected: boolean;
  credentialsConfigured: boolean;
  hasClientId: boolean;
  hasClientSecret: boolean;
  hasRefreshToken: boolean;
  connectedEmail: string | null;
  calendarSyncId: string | null;
  clientIdLastFour: string | null;
  scopes: readonly string[];
  sources: Record<GoogleSecretKind, "database" | "environment" | "missing">;
}

/**
 * Throws immediately if any requested OAuth scope tries to grant autonomous `gmail.send`
 * or unrestricted `mail.google.com` access.
 */
export function assertGoogleScopesSafe(scopes: ReadonlyArray<string>): void {
  for (const scope of scopes) {
    const normalized = scope.trim().toLowerCase();
    if (
      normalized.includes("gmail.send") ||
      normalized === "https://mail.google.com/" ||
      normalized === "https://mail.google.com"
    ) {
      throw new GoogleAuthError(
        `Blocked Google scope "${scope}": JARVIS v8 forbids autonomous email sending scopes.`,
        "forbidden_scope_or_endpoint",
      );
    }
  }
}

/**
 * Throws immediately if an HTTP call targets any Gmail message-send endpoint (`/messages/send`).
 */
export function assertGoogleRequestUrlAllowed(url: string): void {
  if (/\/messages\/send\b/i.test(url) || /\bgmail\.send\b/i.test(url)) {
    throw new GoogleAuthError(
      "Blocked request to Gmail send endpoint: autonomous email sending is strictly forbidden (draft-only).",
      "forbidden_scope_or_endpoint",
    );
  }
}

function getSigningSecretBytes(secretOverride?: string): Uint8Array {
  const raw = (secretOverride ?? process.env.AUTH_SECRET)?.trim();
  if (!raw || raw.length < 32) {
    throw new Error("AUTH_SECRET must be at least 32 characters.");
  }
  return new TextEncoder().encode(raw);
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

/**
 * Resolves Google OAuth2 Client ID, Client Secret, and optional Refresh Token
 * from encrypted `ProviderSecret` rows with `.env` fallback.
 */
export async function resolveGoogleOAuthCredentials(
  prismaOverride?: OptionalGooglePrismaClient | null,
  secretOverride?: string,
): Promise<GoogleWorkspaceCredentials | null> {
  const values: Record<GoogleSecretKind, string | null> = {
    google_client_id:
      process.env[GOOGLE_ENV_MAP.google_client_id]?.trim() || null,
    google_client_secret:
      process.env[GOOGLE_ENV_MAP.google_client_secret]?.trim() || null,
    google_refresh_token:
      process.env[GOOGLE_ENV_MAP.google_refresh_token]?.trim() || null,
  };

  const skipDefaultDb =
    prismaOverride === null ||
    (prismaOverride === undefined &&
      isTestRuntime() &&
      !process.env.DATABASE_URL);

  if (!skipDefaultDb) {
    try {
      const prisma = (prismaOverride ??
        getPrisma()) as OptionalGooglePrismaClient;
      if (prisma?.providerSecret?.findMany) {
        const rows = await prisma.providerSecret.findMany({
          where: { provider: { in: [...GOOGLE_SECRET_KINDS] } },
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
          if (!GOOGLE_SECRET_KINDS.includes(row.provider as GoogleSecretKind)) {
            continue;
          }
          try {
            const plain = decryptSecret(
              {
                ciphertext: row.ciphertext,
                iv: row.iv,
                authTag: row.authTag,
              },
              secretOverride,
            ).trim();
            if (plain) {
              values[row.provider as GoogleSecretKind] = plain;
            }
          } catch {
            // Keep env fallback if ciphertext was rotated
          }
        }
      }
    } catch {
      // Keep env fallback if DB pool unavailable
    }
  }

  if (!values.google_client_id || !values.google_client_secret) {
    return null;
  }

  return {
    clientId: values.google_client_id,
    clientSecret: values.google_client_secret,
    refreshToken: values.google_refresh_token,
  };
}

/**
 * Returns sanitized Google Workspace connection status for `/admin/settings`
 * without exposing Client Secret or Refresh Token plaintext.
 */
export async function getGoogleWorkspaceStatus(
  prismaOverride?: OptionalGooglePrismaClient | null,
): Promise<GoogleWorkspaceStatus> {
  const rowMap = new Map<
    GoogleSecretKind,
    { lastFour: string; updatedAt: Date }
  >();

  const skipDefaultDb =
    prismaOverride === null ||
    (prismaOverride === undefined &&
      isTestRuntime() &&
      !process.env.DATABASE_URL);

  if (!skipDefaultDb) {
    try {
      const prisma = (prismaOverride ??
        getPrisma()) as OptionalGooglePrismaClient;
      if (prisma?.providerSecret?.findMany) {
        const rows = await prisma.providerSecret.findMany({
          where: { provider: { in: [...GOOGLE_SECRET_KINDS] } },
          select: {
            provider: true,
            ciphertext: true,
            iv: true,
            authTag: true,
            lastFour: true,
            updatedAt: true,
          },
        });
        for (const r of rows) {
          if (GOOGLE_SECRET_KINDS.includes(r.provider as GoogleSecretKind)) {
            rowMap.set(r.provider as GoogleSecretKind, {
              lastFour: r.lastFour,
              updatedAt: r.updatedAt,
            });
          }
        }
      }
    } catch {
      // Continue with env fallback inspection
    }
  }

  const sources = {} as Record<
    GoogleSecretKind,
    "database" | "environment" | "missing"
  >;
  for (const kind of GOOGLE_SECRET_KINDS) {
    if (rowMap.has(kind)) {
      sources[kind] = "database";
    } else if (process.env[GOOGLE_ENV_MAP[kind]]?.trim()) {
      sources[kind] = "environment";
    } else {
      sources[kind] = "missing";
    }
  }

  const canReadSettings =
    !skipDefaultDb && (!prismaOverride || "jarvisSettings" in prismaOverride);
  const settings = canReadSettings
    ? await getJarvisSettings(prismaOverride ?? undefined).catch(() => null)
    : null;

  const envClientId =
    process.env[GOOGLE_ENV_MAP.google_client_id]?.trim() || "";
  const clientIdLastFour =
    rowMap.get("google_client_id")?.lastFour ??
    (envClientId ? envClientId.slice(-4) : null);

  const hasClientId = sources.google_client_id !== "missing";
  const hasClientSecret = sources.google_client_secret !== "missing";
  const hasRefreshToken = sources.google_refresh_token !== "missing";

  return {
    connected: hasClientId && hasClientSecret && hasRefreshToken,
    credentialsConfigured: hasClientId && hasClientSecret,
    hasClientId,
    hasClientSecret,
    hasRefreshToken,
    connectedEmail: settings?.googleConnectedEmail ?? null,
    calendarSyncId: settings?.googleCalendarSyncId ?? null,
    clientIdLastFour,
    scopes: GOOGLE_WORKSPACE_ALLOWED_SCOPES,
    sources,
  };
}

/**
 * Encrypts and stores OAuth Client ID and/or Client Secret in `ProviderSecret`.
 */
export async function saveGoogleClientCredentials(
  input: { clientId?: string; clientSecret?: string },
  options?: {
    prisma?: OptionalGooglePrismaClient;
    secretOverride?: string;
  },
): Promise<GoogleWorkspaceStatus> {
  const prisma = (options?.prisma ?? getPrisma()) as OptionalGooglePrismaClient;
  if (!prisma?.providerSecret?.upsert) {
    throw new Error("providerSecret database delegate is unavailable.");
  }

  const pairs: Array<[GoogleSecretKind, string | undefined]> = [
    ["google_client_id", input.clientId],
    ["google_client_secret", input.clientSecret],
  ];

  for (const [provider, rawVal] of pairs) {
    const trimmed = rawVal?.trim();
    if (!trimmed) continue;
    const enc = encryptSecret(trimmed, options?.secretOverride);
    await prisma.providerSecret.upsert({
      where: { provider },
      update: {
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        lastFour: enc.lastFour,
      },
      create: {
        provider,
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        lastFour: enc.lastFour,
      },
    });
  }

  return getGoogleWorkspaceStatus(prisma);
}

/**
 * Signs a short-lived CSRF `state` token for the Google OAuth2 authorization redirect.
 */
export async function createGoogleOAuthState(
  sub: string,
  secretOverride?: string,
): Promise<string> {
  return new SignJWT({
    purpose: "google_oauth_connect",
    nonce: crypto.randomBytes(16).toString("hex"),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setSubject(sub)
    .setIssuedAt()
    .setExpirationTime("10m")
    .sign(getSigningSecretBytes(secretOverride));
}

/**
 * Verifies the Google OAuth2 `state` token returned to the callback route.
 */
export async function verifyGoogleOAuthState(
  state: string,
  secretOverride?: string,
): Promise<{ sub: string } | null> {
  try {
    const { payload } = await jwtVerify(
      state,
      getSigningSecretBytes(secretOverride),
      { algorithms: ["HS256"] },
    );
    if (
      payload.purpose !== "google_oauth_connect" ||
      typeof payload.sub !== "string" ||
      !payload.sub
    ) {
      return null;
    }
    return { sub: payload.sub };
  } catch {
    return null;
  }
}

/**
 * Builds Google's OAuth2 offline consent URL requesting ONLY safe Calendar + Gmail Modify
 * + Userinfo Email scopes (never `gmail.send`).
 */
export function buildGoogleConsentUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  scopes?: ReadonlyArray<string>;
}): string {
  const scopes = params.scopes ?? GOOGLE_WORKSPACE_ALLOWED_SCOPES;
  assertGoogleScopesSafe(scopes);

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", params.clientId.trim());
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", "consent");
  url.searchParams.set("include_granted_scopes", "true");
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", params.state);
  return url.toString();
}

async function cacheAccessToken(
  accessToken: string,
  redisOverride?: GoogleRedisClient | null,
): Promise<void> {
  const redis =
    redisOverride !== undefined
      ? redisOverride
      : await getUpstashRedisClient().catch(() => null);
  if (!redis) return;
  try {
    await redis.set(GOOGLE_ACCESS_TOKEN_CACHE_KEY, accessToken, {
      ex: GOOGLE_ACCESS_TOKEN_TTL_SECONDS,
    });
  } catch {
    // Cache failure is non-fatal
  }
}

async function clearCachedAccessToken(
  redisOverride?: GoogleRedisClient | null,
): Promise<void> {
  const redis =
    redisOverride !== undefined
      ? redisOverride
      : await getUpstashRedisClient().catch(() => null);
  if (!redis) return;
  try {
    if (typeof (redis as GoogleRedisClient).del === "function") {
      await (redis as { del: (...k: string[]) => Promise<unknown> }).del(
        GOOGLE_ACCESS_TOKEN_CACHE_KEY,
      );
    } else {
      await redis.set(GOOGLE_ACCESS_TOKEN_CACHE_KEY, "", { ex: 1 });
    }
  } catch {
    // Non-fatal
  }
}

/**
 * Exchanges an OAuth2 authorization `code` for access & refresh tokens, verifies
 * the connected Google email, encrypts the refresh token into `ProviderSecret`,
 * updates `JarvisSettings.googleConnectedEmail`, and warms Redis token cache.
 */
export async function exchangeGoogleCodeForTokens(params: {
  code: string;
  redirectUri: string;
  prisma?: OptionalGooglePrismaClient;
  redis?: GoogleRedisClient | null;
  fetchImpl?: typeof fetch;
  secretOverride?: string;
}): Promise<{
  connectedEmail: string | null;
  hasRefreshToken: boolean;
}> {
  const prisma = (params.prisma ?? getPrisma()) as OptionalGooglePrismaClient;
  const creds = await resolveGoogleOAuthCredentials(
    prisma,
    params.secretOverride,
  );
  if (!creds) {
    throw new GoogleAuthError(
      "Google OAuth Client ID and Client Secret must be configured first.",
      "missing_credentials",
    );
  }

  const fetchFn = params.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    code: params.code,
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    redirect_uri: params.redirectUri,
    grant_type: "authorization_code",
  });

  const tokenRes = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const tokenJson = (await tokenRes.json().catch(() => null)) as {
    access_token?: string;
    refresh_token?: string;
    scope?: string;
    error?: string;
    error_description?: string;
  } | null;

  if (!tokenRes.ok || !tokenJson?.access_token) {
    throw new GoogleAuthError(
      tokenJson?.error_description ||
        tokenJson?.error ||
        `Google token exchange failed (HTTP ${tokenRes.status}).`,
      "oauth_failed",
    );
  }

  if (tokenJson.scope) {
    assertGoogleScopesSafe(tokenJson.scope.split(/\s+/).filter(Boolean));
  }

  if (tokenJson.refresh_token && prisma.providerSecret?.upsert) {
    const enc = encryptSecret(tokenJson.refresh_token, params.secretOverride);
    await prisma.providerSecret.upsert({
      where: { provider: "google_refresh_token" },
      update: {
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        lastFour: enc.lastFour,
      },
      create: {
        provider: "google_refresh_token",
        ciphertext: enc.ciphertext,
        iv: enc.iv,
        authTag: enc.authTag,
        lastFour: enc.lastFour,
      },
    });
  }

  let connectedEmail: string | null = null;
  try {
    const userRes = await fetchFn(
      "https://www.googleapis.com/oauth2/v2/userinfo",
      {
        headers: { Authorization: `Bearer ${tokenJson.access_token}` },
      },
    );
    if (userRes.ok) {
      const userJson = (await userRes.json().catch(() => null)) as {
        email?: string;
      } | null;
      if (typeof userJson?.email === "string" && userJson.email.trim()) {
        connectedEmail = userJson.email.trim();
      }
    }
  } catch {
    // Non-fatal: email lookup is informational
  }

  if (connectedEmail && prisma.jarvisSettings) {
    await updateGoogleWorkspaceSettings(
      { googleConnectedEmail: connectedEmail },
      prisma,
    ).catch(() => {});
  }

  await cacheAccessToken(tokenJson.access_token, params.redis);

  return {
    connectedEmail,
    hasRefreshToken: Boolean(tokenJson.refresh_token || creds.refreshToken),
  };
}

/**
 * Returns a fresh Google OAuth2 access token from Redis (`jarvis:google:access-token:v1`)
 * or mints a new one via the stored AES-256-GCM refresh token (`3000s` Redis TTL).
 */
export async function getGoogleAccessToken(options?: {
  prisma?: OptionalGooglePrismaClient | null;
  redis?: GoogleRedisClient | null;
  fetchImpl?: typeof fetch;
  forceRefresh?: boolean;
  secretOverride?: string;
}): Promise<string> {
  const redis =
    options?.redis !== undefined
      ? options.redis
      : await getUpstashRedisClient().catch(() => null);

  if (!options?.forceRefresh && redis) {
    try {
      const [cached] = await redis.mget<[string | null]>(
        GOOGLE_ACCESS_TOKEN_CACHE_KEY,
      );
      if (typeof cached === "string" && cached.trim()) {
        return cached.trim();
      }
    } catch {
      // Fall through to refresh exchange
    }
  }

  const creds = await resolveGoogleOAuthCredentials(
    options?.prisma,
    options?.secretOverride,
  );
  if (!creds) {
    throw new GoogleAuthError(
      "Google OAuth Client ID and Client Secret are not configured.",
      "missing_credentials",
    );
  }
  if (!creds.refreshToken) {
    throw new GoogleAuthError(
      "Google Workspace is not connected yet. Connect your account in /admin/settings.",
      "not_connected",
    );
  }

  const fetchFn = options?.fetchImpl ?? fetch;
  const body = new URLSearchParams({
    client_id: creds.clientId,
    client_secret: creds.clientSecret,
    refresh_token: creds.refreshToken,
    grant_type: "refresh_token",
  });

  const res = await fetchFn("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: body.toString(),
  });

  const data = (await res.json().catch(() => null)) as {
    access_token?: string;
    error?: string;
    error_description?: string;
  } | null;

  if (!res.ok || !data?.access_token) {
    const errCode =
      data?.error === "invalid_grant" ? "invalid_grant" : "oauth_failed";
    throw new GoogleAuthError(
      data?.error_description ||
        data?.error ||
        `Failed to refresh Google access token (HTTP ${res.status}).`,
      errCode,
    );
  }

  await cacheAccessToken(data.access_token, redis);
  return data.access_token;
}

/**
 * Authenticated Google REST helper enforcing URL send-block guardrails (`assertGoogleRequestUrlAllowed`)
 * and automatic single retry on HTTP 401 with forced token refresh.
 */
export async function googleAuthorizedFetch(
  url: string,
  init: RequestInit = {},
  deps?: {
    prisma?: OptionalGooglePrismaClient | null;
    redis?: GoogleRedisClient | null;
    fetchImpl?: typeof fetch;
    secretOverride?: string;
  },
): Promise<Response> {
  assertGoogleRequestUrlAllowed(url);

  const fetchFn = deps?.fetchImpl ?? fetch;
  let token = await getGoogleAccessToken(deps);

  const perform = (bearer: string) => {
    const headers = new Headers(init.headers);
    headers.set("Authorization", `Bearer ${bearer}`);
    return fetchFn(url, { ...init, headers });
  };

  const startedAt = performance.now();
  let res = await perform(token);
  if (res.status === 401) {
    await clearCachedAccessToken(deps?.redis);
    token = await getGoogleAccessToken({ ...deps, forceRefresh: true });
    res = await perform(token);
  }

  const isGmail = url.includes("/gmail/");
  import("../usage-log")
    .then(({ recordApiUsage }) =>
      recordApiUsage({
        surface: "google_workspace",
        operation: isGmail ? "gmail" : "calendar",
        backend: "provider",
        provider: "google",
        model: isGmail ? "gmail-v1" : "calendar-v3",
        latencyMs: Math.round(performance.now() - startedAt),
        statusCode: res.status,
        errorMessage: res.ok ? undefined : `HTTP ${res.status}`,
      }),
    )
    .catch(() => {});

  return res;
}

/**
 * Disconnects Google Workspace OAuth (`scope="connection"`) or clears all Google OAuth
 * credentials (`scope="all"`), revoking cached Redis tokens and clearing settings metadata.
 */
export async function clearGoogleWorkspaceCredentials(options?: {
  scope?: "connection" | "all";
  prisma?: OptionalGooglePrismaClient;
  redis?: GoogleRedisClient | null;
  fetchImpl?: typeof fetch;
}): Promise<GoogleWorkspaceStatus> {
  const scope = options?.scope ?? "connection";
  const prisma = (options?.prisma ?? getPrisma()) as OptionalGooglePrismaClient;

  const creds = await resolveGoogleOAuthCredentials(prisma).catch(() => null);
  if (creds?.refreshToken) {
    try {
      const fetchFn = options?.fetchImpl ?? fetch;
      await fetchFn(
        `https://oauth2.googleapis.com/revoke?token=${encodeURIComponent(creds.refreshToken)}`,
        { method: "POST" },
      ).catch(() => {});
    } catch {
      // Best-effort remote revoke
    }
  }

  const providersToDelete: GoogleSecretKind[] =
    scope === "all" ? [...GOOGLE_SECRET_KINDS] : ["google_refresh_token"];

  if (prisma.providerSecret?.deleteMany) {
    await prisma.providerSecret.deleteMany({
      where: { provider: { in: providersToDelete } },
    });
  }

  if (prisma.jarvisSettings) {
    await updateGoogleWorkspaceSettings(
      { googleConnectedEmail: null, googleCalendarSyncId: null },
      prisma,
    ).catch(() => {});
  }

  await clearCachedAccessToken(options?.redis);
  return getGoogleWorkspaceStatus(prisma);
}
