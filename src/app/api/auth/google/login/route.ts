/**
 * @file route.ts
 * @description Initiates unified Google OAuth 2.0 + PKCE SSO login, optionally
 *              requesting Google Workspace scopes in a single consent screen.
 */

import crypto from "node:crypto";
import { SignJWT } from "jose";
import { NextResponse, type NextRequest } from "next/server";
import {
  assertGoogleScopesSafe,
  resolveGoogleOAuthCredentials,
} from "@/server/jarvis/google/google-auth";

export const OAUTH_STATE_COOKIE = "jarvis_oauth_state";
const OAUTH_STATE_MAX_AGE_SECONDS = 600;

const BASE_SCOPES = ["openid", "email", "profile"] as const;
const WORKSPACE_SCOPES = [
  "https://www.googleapis.com/auth/calendar",
  "https://www.googleapis.com/auth/gmail.modify",
  "https://www.googleapis.com/auth/tasks",
  "https://www.googleapis.com/auth/drive.file",
] as const;

function getAuthSecret(): Uint8Array {
  const secret = process.env.AUTH_SECRET;
  if (!secret || secret.length < 32) {
    throw new Error("AUTH_SECRET must be at least 32 characters");
  }
  return new TextEncoder().encode(secret);
}

function toBase64Url(buffer: Buffer): string {
  return buffer
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

export function buildUnifiedGoogleAuthUrl(params: {
  clientId: string;
  redirectUri: string;
  state: string;
  codeChallenge: string;
  includeWorkspace: boolean;
  prompt: "consent" | "select_account";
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

export async function GET(request: NextRequest) {
  const credentials = await resolveGoogleOAuthCredentials();
  if (!credentials || !credentials.clientId || !credentials.clientSecret) {
    return NextResponse.redirect(
      new URL("/admin/login?error=google_not_configured", request.url),
    );
  }

  const includeWorkspaceParam =
    request.nextUrl.searchParams.get("includeWorkspace");
  const includeWorkspace = includeWorkspaceParam !== "0";

  const promptParam = request.nextUrl.searchParams.get("prompt");
  const prompt: "consent" | "select_account" =
    promptParam === "select_account"
      ? "select_account"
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

  const redirectUri = `${request.nextUrl.origin}/api/auth/google/callback`;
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
