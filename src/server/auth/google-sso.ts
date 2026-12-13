/**
 * @file google-sso.ts
 * @description Google OAuth 2.0 + PKCE SSO login URL builder, callback verifier,
 *              ADMIN_EMAIL gate, Workspace token persistence, and waitlist confirmation.
 *
 * @responsibilities
 * - Build unified Google OAuth authorization URLs with hard gmail.send guardrails.
 * - Validate OAuth state/PKCE, exchange authorization codes, and verify Google email.
 * - Provision authorized owner/member sessions or non-privileged waitlist Users.
 * - Confirm SaaS launch waitlist opt-in via signed jarvis_waitlist_ctx cookies.
 *
 * @dependencies
 * - jose, node:crypto, next/server
 * - @/server/auth/session
 * - @/server/auth/user-service
 * - @/server/crypto/provider-encryption
 * - @/server/http/api-route
 * - @/server/jarvis/google/google-auth
 */

import crypto from "node:crypto";
import { jwtVerify, SignJWT } from "jose";
import { after, NextResponse, type NextRequest } from "next/server";
import { getPrisma } from "@/server/db/prisma";
import {
  createSessionToken,
  getAuthSecret,
  getSessionCookieSetOptions,
  SESSION_COOKIE,
} from "@/server/auth/session";
import {
  ensureOwnerUserAndBackfill,
  isAuthorizedAdminEmail,
  isSaasModeEnabled,
  signWaitlistContextCookie,
  upsertGoogleUser,
  verifyWaitlistContextCookie,
  WAITLIST_CONTEXT_COOKIE,
  type UserServicePrismaClient,
} from "@/server/auth/user-service";
import { encryptSecret } from "@/server/crypto/provider-encryption";
import { resolveTenantAdminOrigin } from "@/server/auth/plane-hosts";
import { resolveRequestOrigin } from "@/server/http/api-route";
import { getUpstashRedisClient } from "@/server/jarvis/circuit-breaker";
import {
  assertGoogleScopesSafe,
  resolveGoogleOAuthCredentials,
  type GoogleWorkspaceCredentials,
  type OptionalGooglePrismaClient,
} from "@/server/jarvis/google/google-auth";
import {
  invalidateKeysHotCache,
  invalidateSettingsHotCache,
} from "@/server/jarvis/hot-cache";
import { clearJarvisSettingsCache } from "@/server/jarvis/voice-settings-repository";

export const OAUTH_STATE_COOKIE = "jarvis_oauth_state";
export const OAUTH_STATE_MAX_AGE_SECONDS = 600;

const BASE_SCOPES = ["openid", "email", "profile"] as const;
const WORKSPACE_SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/drive.file",
] as const;

export type GoogleOAuthPrompt =
  "consent" | "select_account" | "select_account consent";

export interface GoogleCallbackDeps {
  prisma?: UserServicePrismaClient;
  fetchImpl?: typeof fetch;
  credentials?: GoogleWorkspaceCredentials | null;
  scheduleAfter?: (fn: () => Promise<void>) => void;
  skipRedis?: boolean;
}

function toBase64Url(buffer: Buffer): string {
  return buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

/**
 * Builds the Google OAuth 2.0 authorization URL, asserting draft-only Gmail safety.
 */
export function buildUnifiedGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  includeWorkspace: boolean;
  prompt: GoogleOAuthPrompt;
}): string {
  const scopes: string[] = [...BASE_SCOPES];
  if (params.includeWorkspace) {
    scopes.push(...WORKSPACE_SCOPES);
  }

  // Hard Security Guard: never request gmail.send
  assertGoogleScopesSafe(scopes);
  if (scopes.some((scope) => scope.includes("gmail.send"))) {
    throw new Error("Forbidden scope: gmail.send is strictly prohibited");
  }

  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.searchParams.set("client_id", params.clientId);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("access_type", "offline");
  url.searchParams.set("prompt", params.prompt);
  url.searchParams.set("scope", scopes.join(" "));
  url.searchParams.set("state", params.state);
  url.searchParams.set("code_challenge", params.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  return url.toString();
}

/**
 * Initiates Google OAuth 2.0 + PKCE SSO login and sets signed state cookie.
 */
export async function initiateGoogleOAuthLogin(request: NextRequest) {
  const origin = resolveRequestOrigin(request);
  const credentials = await resolveGoogleOAuthCredentials();
  if (!credentials || !credentials.clientId || !credentials.clientSecret) {
    return NextResponse.redirect(
      new URL("/admin/login?error=google_not_configured", origin),
    );
  }

  const includeWorkspaceParam =
    request.nextUrl.searchParams.get("includeWorkspace");
  const includeWorkspace = includeWorkspaceParam !== "0";

  const promptParam = request.nextUrl.searchParams.get("prompt");
  const prompt: GoogleOAuthPrompt =
    promptParam === "select_account"
      ? credentials.refreshToken
        ? "select_account"
        : "select_account consent"
      : credentials.refreshToken
        ? "select_account"
        : "consent";

  const state = crypto.randomBytes(32).toString("hex");
  const codeVerifier = toBase64Url(crypto.randomBytes(32));
  const codeChallenge = toBase64Url(
    crypto.createHash("sha256").update(codeVerifier).digest(),
  );

  const signedStateToken = await new SignJWT({
    state,
    codeVerifier,
    includeWorkspace,
    createdAt: Date.now(),
  })
    .setProtectedHeader({ alg: "HS256" })
    .setIssuedAt()
    .setExpirationTime(`${OAUTH_STATE_MAX_AGE_SECONDS}s`)
    .sign(getAuthSecret());

  const redirectUri = `${origin}/api/auth/google/callback`;
  const authUrl = buildUnifiedGoogleAuthUrl({
    clientId: credentials.clientId,
    redirectUri,
    state,
    codeChallenge,
    includeWorkspace,
    prompt,
  });

  const response = NextResponse.redirect(authUrl);
  response.cookies.set(OAUTH_STATE_COOKIE, signedStateToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: OAUTH_STATE_MAX_AGE_SECONDS,
  });
  return response;
}

/**
 * Handles Google OAuth 2.0 callback, PKCE verification, .env ADMIN_EMAIL gate,
 * Workspace token persistence, and non-admin waitlist capture.
 */
export async function handleGoogleOAuthCallback(
  request: NextRequest,
  deps?: GoogleCallbackDeps,
) {
  const origin = resolveRequestOrigin(request);
  const errorParam = request.nextUrl.searchParams.get("error");
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const stateCookie = request.cookies.get(OAUTH_STATE_COOKIE)?.value;

  const clearStateAndRedirect = (path: string) => {
    const res = NextResponse.redirect(new URL(path, origin));
    res.cookies.delete(OAUTH_STATE_COOKIE);
    return res;
  };

  if (errorParam || !code || !state || !stateCookie) {
    return clearStateAndRedirect("/admin/login?error=oauth_cancelled");
  }

  let codeVerifier = "";
  try {
    const { payload } = await jwtVerify(stateCookie, getAuthSecret(), {
      algorithms: ["HS256"],
    });
    const expectedState =
      typeof payload.state === "string" ? payload.state : "";
    codeVerifier =
      typeof payload.codeVerifier === "string" ? payload.codeVerifier : "";

    if (
      !expectedState ||
      !codeVerifier ||
      !safeTimingEqual(state, expectedState)
    ) {
      return clearStateAndRedirect("/admin/login?error=oauth_cancelled");
    }
  } catch {
    return clearStateAndRedirect("/admin/login?error=oauth_cancelled");
  }

  const prisma = deps?.prisma ?? getPrisma();
  const credentials =
    deps?.credentials !== undefined
      ? deps.credentials
      : await resolveGoogleOAuthCredentials(
          deps?.prisma
            ? (deps.prisma as unknown as OptionalGooglePrismaClient)
            : undefined,
        );
  if (!credentials || !credentials.clientId || !credentials.clientSecret) {
    return clearStateAndRedirect("/admin/login?error=google_not_configured");
  }

  const fetchImpl = deps?.fetchImpl ?? fetch;
  const redirectUri = `${origin}/api/auth/google/callback`;
  const tokenRes = await fetchImpl("https://oauth2.googleapis.com/token", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({
      code,
      client_id: credentials.clientId,
      client_secret: credentials.clientSecret,
      redirect_uri: redirectUri,
      grant_type: "authorization_code",
      code_verifier: codeVerifier,
    }),
  });

  if (!tokenRes.ok) {
    const errBody = await tokenRes.text().catch(() => "");
    console.error(
      "[google-sso] Token exchange failed:",
      tokenRes.status,
      errBody,
    );
    return clearStateAndRedirect("/admin/login?error=oauth_token_failed");
  }

  const tokens = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
    scope?: string;
  };

  if (!tokens.access_token) {
    return clearStateAndRedirect("/admin/login?error=oauth_token_failed");
  }

  if (tokens.scope) {
    try {
      assertGoogleScopesSafe(tokens.scope.split(/\s+/).filter(Boolean));
    } catch {
      return clearStateAndRedirect("/admin/login?error=forbidden_scope");
    }
  }

  const userInfoRes = await fetchImpl(
    "https://openidconnect.googleapis.com/v1/userinfo",
    {
      headers: { Authorization: `Bearer ${tokens.access_token}` },
    },
  );

  if (!userInfoRes.ok) {
    return clearStateAndRedirect("/admin/login?error=userinfo_failed");
  }

  const userInfo = (await userInfoRes.json()) as {
    sub?: string;
    email?: string;
    email_verified?: boolean;
    name?: string;
    picture?: string;
  };

  if (!userInfo.email || userInfo.email_verified !== true) {
    return clearStateAndRedirect("/admin/login?error=email_not_verified");
  }

  const isOwner = isAuthorizedAdminEmail(userInfo.email);
  const saasEnabled = isSaasModeEnabled();

  if (isOwner || saasEnabled) {
    const user = await upsertGoogleUser(
      {
        email: userInfo.email,
        name: userInfo.name ?? null,
        avatarUrl: userInfo.picture ?? null,
        googleSub: userInfo.sub ?? null,
      },
      { isOwner, isActiveAccess: true },
      prisma,
    );

    if (user.status === "suspended") {
      const res = clearStateAndRedirect("/admin/login?error=account_suspended");
      res.cookies.delete(SESSION_COOKIE);
      res.cookies.delete(WAITLIST_CONTEXT_COOKIE);
      return res;
    }

    if (isOwner) {
      const schedule = deps?.scheduleAfter ?? ((fn) => after(fn));
      schedule(async () => {
        await ensureOwnerUserAndBackfill(user.id, prisma).catch(() => {});
      });

      if (tokens.refresh_token) {
        const encrypted = encryptSecret(tokens.refresh_token);
        await prisma.providerSecret.upsert({
          where: {
            tenantId_provider: {
              tenantId: "default",
              provider: "google_refresh_token",
            },
          },
          create: {
            provider: "google_refresh_token",
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            authTag: encrypted.authTag,
            lastFour: tokens.refresh_token.slice(-4),
          },
          update: {
            ciphertext: encrypted.ciphertext,
            iv: encrypted.iv,
            authTag: encrypted.authTag,
            lastFour: tokens.refresh_token.slice(-4),
          },
        });

        await prisma.jarvisSettings.upsert({
          where: { id: "default" },
          create: {
            id: "default",
            googleConnectedEmail: user.email,
            userId: user.id,
          },
          update: {
            googleConnectedEmail: user.email,
            userId: user.id,
          },
        });

        clearJarvisSettingsCache();
        if (!deps?.skipRedis) {
          await Promise.all([
            invalidateKeysHotCache().catch(() => {}),
            invalidateSettingsHotCache().catch(() => {}),
          ]);
        }
      }

      if (!deps?.skipRedis) {
        const redis = await getUpstashRedisClient().catch(() => null);
        if (redis && tokens.access_token) {
          const ttl = Math.max(
            60,
            Math.min(3500, (tokens.expires_in ?? 3600) - 60),
          );
          await redis
            .set("jarvis:google:access-token:v1", tokens.access_token, {
              ex: ttl,
            })
            .catch(() => {});
        }
      }
    }

    const onboardingComplete = Boolean(user.onboardingCompletedAt);
    const sessionToken = await createSessionToken({
      sub: user.id,
      userId: user.id,
      email: user.email,
      name: user.name ?? user.email,
      role: user.role as "owner" | "member" | "waitlist",
      status: user.status as "active" | "waitlist" | "suspended",
      onboardingComplete,
    });

    const destination = onboardingComplete
      ? "/admin/chat"
      : "/admin/onboarding";
    const tenantAdminOrigin = resolveTenantAdminOrigin(request);
    const response = NextResponse.redirect(
      new URL(destination, tenantAdminOrigin),
    );
    response.cookies.delete(OAUTH_STATE_COOKIE);
    response.cookies.delete(WAITLIST_CONTEXT_COOKIE);
    response.cookies.set(
      SESSION_COOKIE,
      sessionToken,
      getSessionCookieSetOptions(),
    );
    return response;
  }

  // Case 2: Unauthorized Email & SAAS_MODE !== "true"
  const waitlistUser = await upsertGoogleUser(
    {
      email: userInfo.email,
      name: userInfo.name ?? null,
      avatarUrl: userInfo.picture ?? null,
      googleSub: userInfo.sub ?? null,
    },
    { isOwner: false, isActiveAccess: false },
    prisma,
  );

  const waitlistCtxToken = await signWaitlistContextCookie({
    userId: waitlistUser.id,
    email: waitlistUser.email,
    name: waitlistUser.name,
    avatarUrl: waitlistUser.avatarUrl,
  });

  const response = NextResponse.redirect(
    new URL("/admin/login?notice=saas_coming_soon", origin),
  );
  response.cookies.delete(OAUTH_STATE_COOKIE);
  response.cookies.delete(SESSION_COOKIE);
  response.cookies.set(WAITLIST_CONTEXT_COOKIE, waitlistCtxToken, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    path: "/",
    maxAge: 900,
  });
  return response;
}

/**
 * Confirms SaaS early-access waitlist opt-in for non-admin users verified
 * via the signed jarvis_waitlist_ctx cookie.
 */
export async function confirmWaitlistOptIn(
  token: string | undefined,
  prismaOverride?: UserServicePrismaClient,
) {
  if (!token) {
    return NextResponse.json(
      { error: "Waitlist session expired. Please sign in again." },
      { status: 401 },
    );
  }

  const context = await verifyWaitlistContextCookie(token);
  if (!context) {
    return NextResponse.json(
      { error: "Invalid waitlist session." },
      { status: 401 },
    );
  }

  try {
    const prisma = prismaOverride ?? getPrisma();
    const existing = await prisma.user.findUnique({
      where: { id: context.userId },
      select: { id: true, email: true, saasWaitlistOptInAt: true },
    });

    if (!existing) {
      return NextResponse.json(
        { error: "Waitlist profile not found. Please sign in again." },
        { status: 404 },
      );
    }

    const updated = existing.saasWaitlistOptInAt
      ? existing
      : await prisma.user.update({
          where: { id: context.userId },
          data: { saasWaitlistOptInAt: new Date() },
          select: {
            id: true,
            email: true,
            saasWaitlistOptInAt: true,
          },
        });

    return NextResponse.json({
      ok: true,
      email: updated.email,
      saasWaitlistOptInAt: updated.saasWaitlistOptInAt,
    });
  } catch {
    return NextResponse.json(
      { error: "Unable to confirm waitlist reservation." },
      { status: 500 },
    );
  }
}
