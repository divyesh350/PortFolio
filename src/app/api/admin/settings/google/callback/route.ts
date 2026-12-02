/**
 * @file route.ts
 * @description Handles Google OAuth2 authorization callback (`GET /api/admin/settings/google/callback`),
 *              verifies CSRF `state`, exchanges the authorization code for an encrypted refresh token,
 *              and redirects back to `/admin/settings?tab=integrations`.
 *
 * @responsibilities
 * - Enforce active admin session and verify signed `state` matching `session.sub`.
 * - Handle OAuth error responses cleanly without crashing.
 * - Exchange `code` for encrypted `google_refresh_token`, email, and Redis access-token cache.
 *
 * @dependencies
 * - next/server
 * - src/server/auth/session: requireAdminSession
 * - src/server/jarvis/google/google-auth: verifyGoogleOAuthState, exchangeGoogleCodeForTokens
 *
 * @usedBy
 * - Google OAuth2 redirect flow
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { type NextRequest, NextResponse } from "next/server";
import { requireAdminSession } from "@/server/auth/session";
import {
  exchangeGoogleCodeForTokens,
  verifyGoogleOAuthState,
} from "@/server/jarvis/google/google-auth";

function resolveAppOrigin(req: NextRequest): string {
  const configured = process.env.NEXT_PUBLIC_APP_URL?.trim();
  if (configured) {
    return configured.replace(/\/+$/, "");
  }
  return req.nextUrl.origin.replace(/\/+$/, "");
}

export async function GET(req: NextRequest) {
  let session: { sub: string };
  try {
    session = await requireAdminSession();
  } catch {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }

  const origin = resolveAppOrigin(req);
  const baseSettingsUrl = `${origin}/admin/settings?tab=integrations`;

  const oauthError = req.nextUrl.searchParams.get("error");
  if (oauthError) {
    return NextResponse.redirect(
      `${baseSettingsUrl}&google=error&reason=${encodeURIComponent(oauthError)}`,
    );
  }

  const code = req.nextUrl.searchParams.get("code")?.trim();
  const state = req.nextUrl.searchParams.get("state")?.trim();
  if (!code || !state) {
    return NextResponse.redirect(`${baseSettingsUrl}&google=missing_code`);
  }

  const verified = await verifyGoogleOAuthState(state);
  if (!verified || verified.sub !== session.sub) {
    return NextResponse.redirect(`${baseSettingsUrl}&google=invalid_state`);
  }

  try {
    await exchangeGoogleCodeForTokens({
      code,
      redirectUri: `${origin}/api/admin/settings/google/callback`,
    });
    return NextResponse.redirect(`${baseSettingsUrl}&google=connected`);
  } catch (err) {
    const msg =
      err instanceof Error ? err.message : "OAuth token exchange failed";
    return NextResponse.redirect(
      `${baseSettingsUrl}&google=error&reason=${encodeURIComponent(msg.slice(0, 120))}`,
    );
  }
}
