/**
 * @file route.ts
 * @description Starts Google OAuth2 authorization code flow (`GET /api/admin/settings/google/connect`)
 *              with a signed HS256 CSRF `state` token and safe scopes only (`calendar`, `gmail.modify`,
 *              `userinfo.email`; strictly no `gmail.send`).
 *
 * @responsibilities
 * - Authenticate admin session via `requireAdminSession()`.
 * - Sign CSRF `state` tied to admin user ID.
 * - Redirect to Google OAuth2 consent screen (or return error redirect if Client ID/Secret missing).
 *
 * @dependencies
 * - next/server
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/google/google-auth: resolveGoogleOAuthCredentials, createGoogleOAuthState, buildGoogleConsentUrl
 *
 * @usedBy
 * - src/components/admin/settings/google-workspace-card.tsx
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import {
  buildGoogleConsentUrl,
  createGoogleOAuthState,
  googleConsentScopes,
  resolveGoogleOAuthCredentials,
} from "@/server/jarvis/google/google-auth";

function resolveAppOrigin(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return req.nextUrl.origin.replace(/\/+$/, "");
}

export async function GET(req: NextRequest) {
  let session: { sub: string; email: string; name: string };
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const origin = resolveAppOrigin(req);
  const creds = await resolveGoogleOAuthCredentials();
  if (!creds) {
    return NextResponse.redirect(
      `${origin}/admin/settings?tab=integrations&google=missing_credentials`,
    );
  }

  const redirectUri = `${origin}/api/admin/settings/google/callback`;
  const state = await createGoogleOAuthState(session.sub);
  const includePlaces = req.nextUrl.searchParams.get("includePlaces") === "1";
  const consentUrl = buildGoogleConsentUrl({
    clientId: creds.clientId,
    redirectUri,
    state,
    scopes: googleConsentScopes(includePlaces),
  });

  if (req.nextUrl.searchParams.get("mode") === "json") {
    return NextResponse.json({ ok: true, authUrl: consentUrl, redirectUri });
  }

  return NextResponse.redirect(consentUrl);
}
