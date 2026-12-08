/**
 * @file route.ts
 * @description Handles Google OAuth 2.0 callback, PKCE verification, .env ADMIN_EMAIL
 *              gate, Workspace refresh token persistence, and waitlist capture.
 */

import type { NextRequest } from "next/server";
import { handleGoogleOAuthCallback } from "@/server/auth/google-sso";

export async function GET(request: NextRequest) {
  return handleGoogleOAuthCallback(request);
}
