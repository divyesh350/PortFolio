/**
 * @file route.ts
 * @description Initiates unified Google OAuth 2.0 + PKCE SSO login.
 */

import type { NextRequest } from "next/server";
import { initiateGoogleOAuthLogin } from "@/server/auth/google-sso";

export async function GET(request: NextRequest) {
  return initiateGoogleOAuthLogin(request);
}
