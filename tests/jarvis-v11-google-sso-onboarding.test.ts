import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { NextRequest } from "next/server";
import { buildUnifiedGoogleAuthUrl } from "@/app/api/auth/google/login/route";
import { proxy } from "@/proxy";
import { createSessionToken, SESSION_COOKIE } from "@/server/auth/session";
import {
  isAuthorizedAdminEmail,
  signWaitlistContextCookie,
  verifyWaitlistContextCookie,
} from "@/server/auth/user-service";

const ORIGINAL_ENV = { ...process.env };

describe("JARVIS v11.1 Google SSO Gate & Onboarding", () => {
  beforeEach(() => {
    process.env.AUTH_SECRET =
      "0123456789abcdef0123456789abcdef0123456789abcdef";
    process.env.ADMIN_EMAIL = "divyesh@example.com, backup@example.com";
    process.env.SAAS_MODE = "false";
  });

  afterEach(() => {
    process.env = { ...ORIGINAL_ENV };
  });

  it("enforces ADMIN_EMAIL gate with case-insensitivity and comma-separated list", () => {
    assert.equal(isAuthorizedAdminEmail("divyesh@example.com"), true);
    assert.equal(isAuthorizedAdminEmail("  DIVYESH@EXAMPLE.COM "), true);
    assert.equal(isAuthorizedAdminEmail("backup@example.com"), true);
    assert.equal(isAuthorizedAdminEmail("stranger@gmail.com"), false);
    assert.equal(isAuthorizedAdminEmail(""), false);
  });

  it("builds unified Google OAuth URL without gmail.send scope", () => {
    const authUrl = buildUnifiedGoogleAuthUrl({
      clientId: "test-client-id",
      redirectUri: "https://example.com/api/auth/google/callback",
      state: "state-123",
      codeChallenge: "challenge-123",
      includeWorkspace: true,
      prompt: "consent",
    });

    const parsed = new URL(authUrl);
    const scope = parsed.searchParams.get("scope") ?? "";
    assert.equal(scope.includes("openid"), true);
    assert.equal(
      scope.includes("https://www.googleapis.com/auth/gmail.modify"),
      true,
    );
    assert.equal(
      scope.includes("https://www.googleapis.com/auth/calendar"),
      true,
    );
    assert.equal(scope.includes("gmail.send"), false);
  });

  it("signs and verifies jarvis_waitlist_ctx cookie payload", async () => {
    const token = await signWaitlistContextCookie({
      userId: "user_waitlist_1",
      email: "guest@gmail.com",
      name: "Guest User",
      avatarUrl: "https://example.com/avatar.png",
    });

    const verified = await verifyWaitlistContextCookie(token);
    assert.deepEqual(verified, {
      userId: "user_waitlist_1",
      email: "guest@gmail.com",
      name: "Guest User",
      avatarUrl: "https://example.com/avatar.png",
    });
  });

  it("redirects incomplete onboarding sessions to /admin/onboarding in proxy", async () => {
    const token = await createSessionToken({
      sub: "user_1",
      userId: "user_1",
      email: "divyesh@example.com",
      name: "Divyesh",
      role: "owner",
      onboardingComplete: false,
    });

    const req = new NextRequest("http://localhost:3000/admin/chat", {
      headers: {
        cookie: `${SESSION_COOKIE}=${token}`,
      },
    });

    const res = await proxy(req);
    assert.equal(res.status, 307);
    assert.equal(
      res.headers.get("location")?.includes("/admin/onboarding"),
      true,
    );
  });

  it("redirects completed onboarding sessions away from /admin/onboarding unless rerun=1", async () => {
    const token = await createSessionToken({
      sub: "user_1",
      userId: "user_1",
      email: "divyesh@example.com",
      name: "Divyesh",
      role: "owner",
      onboardingComplete: true,
    });

    const reqNormal = new NextRequest(
      "http://localhost:3000/admin/onboarding",
      {
        headers: {
          cookie: `${SESSION_COOKIE}=${token}`,
        },
      },
    );
    const resNormal = await proxy(reqNormal);
    assert.equal(resNormal.status, 307);
    assert.equal(
      resNormal.headers.get("location")?.includes("/admin/chat"),
      true,
    );

    const reqRerun = new NextRequest(
      "http://localhost:3000/admin/onboarding?rerun=1",
      {
        headers: {
          cookie: `${SESSION_COOKIE}=${token}`,
        },
      },
    );
    const resRerun = await proxy(reqRerun);
    assert.equal(resRerun.status, 200);
  });
});
