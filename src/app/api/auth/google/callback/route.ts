/**
 * @file route.ts
 * @description Handles Google OAuth 2.0 callback, PKCE verification, .env ADMIN_EMAIL
 *              gate, Workspace refresh token persistence, and waitlist capture.
 */

import crypto from "node:crypto";
import { jwtVerify } from "jose";
import { after, NextResponse, type NextRequest } from "next/server";
import { getPrisma } from "@/server/db/prisma";
import { createSessionToken, SESSION_COOKIE } from "@/server/auth/session";
import {
  ensureOwnerUserAndBackfill,
  isAuthorizedAdminEmail,
  isSaasModeEnabled,
  signWaitlistContextCookie,
  upsertGoogleUser,
  WAITLIST_CONTEXT_COOKIE,
} from "@/server/auth/user-service";
import { encryptSecret } from "@/server/crypto/provider-encryption";
import { getUpstashRedisClient } from "@/server/jarvis/circuit-breaker";
import { resolveGoogleOAuthCredentials } from "@/server/jarvis/google/google-auth";
import { OAUTH_STATE_COOKIE } from "../login/route";

const SESSION_MAX_AGE_SECONDS = 60 * 60 * 24 * 7;

function getAuthSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be at least 32 characters");
  }
  return new TextEncoder().encode(secret);
}

function safeTimingEqual(a: string, b: string): boolean {
  const bufA = Buffer.from(a);
  const bufB = Buffer.from(b);
  if (bufA.length !== bufB.length) return false;
  return crypto.timingSafeEqual(bufA, bufB);
}

export async function GET(request: NextRequest) {
  const errorParam = request.nextUrl.searchParams.get("error");
  const code = request.nextUrl.searchParams.get("code");
  const state = request.nextUrl.searchParams.get("state");
  const stateCookie = request.cookies.get(OAUTH_STATE_COOKIE)?.value;

  const clearStateAndRedirect = (path: string) => {
    const res = NextResponse.redirect(new URL(path, request.url));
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

  const credentials = await resolveGoogleOAuthCredentials();
  if (!credentials || !credentials.clientId || !credentials.clientSecret) {
    return clearStateAndRedirect("/admin/login?error=google_not_configured");
  }

  const redirectUri = `${request.nextUrl.origin}/api/auth/google/callback`;
  const tokenRes = await fetch("https://oauth2.googleapis.com/token", {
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
    return clearStateAndRedirect("/admin/login?error=oauth_token_failed");
  }

  const tokens = (await tokenRes.json()) as {
    access_token?: string;
    refresh_token?: string;
    expires_in?: number;
  };

  if (!tokens.access_token) {
    return clearStateAndRedirect("/admin/login?error=oauth_token_failed");
  }

  const userInfoRes = await fetch(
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
    );

    if (isOwner) {
      after(async () => {
        await ensureOwnerUserAndBackfill(user.id).catch(() => {});
      });
    }

    if (tokens.refresh_token) {
      const prisma = getPrisma();
      const encrypted = encryptSecret(tokens.refresh_token);
      await prisma.providerSecret.upsert({
        where: { provider: "google_refresh_token" },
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
          ...(isOwner ? { userId: user.id } : {}),
        },
      });
    }

    const redis = await getUpstashRedisClient();
    if (redis && tokens.access_token) {
      const ttl = Math.max(
        60,
        Math.min(3500, (tokens.expires_in ?? 3600) - 60),
      );
      await redis
        .set("jarvis:google:access-token:v1", tokens.access_token, { ex: ttl })
        .catch(() => {});
    }

    const onboardingComplete = Boolean(user.onboardingCompletedAt);
    const sessionToken = await createSessionToken({
      sub: user.id,
      userId: user.id,
      email: user.email,
      name: user.name ?? user.email,
      role: user.role as "owner" | "member" | "waitlist",
      onboardingComplete,
    });

    const destination = onboardingComplete
      ? "/admin/chat"
      : "/admin/onboarding";
    const response = NextResponse.redirect(new URL(destination, request.url));
    response.cookies.delete(OAUTH_STATE_COOKIE);
    response.cookies.delete(WAITLIST_CONTEXT_COOKIE);
    response.cookies.set(SESSION_COOKIE, sessionToken, {
      httpOnly: true,
      sameSite: "lax",
      secure: process.env.NODE_ENV === "production",
      path: "/",
      maxAge: SESSION_MAX_AGE_SECONDS,
    });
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
  );

  const waitlistCtxToken = await signWaitlistContextCookie({
    userId: waitlistUser.id,
    email: waitlistUser.email,
    name: waitlistUser.name,
    avatarUrl: waitlistUser.avatarUrl,
  });

  const response = NextResponse.redirect(
    new URL("/admin/login?notice=saas_coming_soon", request.url),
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
