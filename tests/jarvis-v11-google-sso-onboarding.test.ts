import assert from "node:assert/strict";
import { afterEach, beforeEach, describe, it } from "node:test";
import { SignJWT } from "jose";
import { NextRequest } from "next/server";
import {
  buildUnifiedGoogleAuthUrl,
  confirmWaitlistOptIn,
  handleGoogleOAuthCallback,
  OAUTH_STATE_COOKIE,
} from "@/server/auth/google-sso";
import {
  buildDeterministicOnboardingDraft,
  completeOnboardingForSession,
} from "@/server/jarvis/onboarding/onboarding-service";
import { config as proxyConfig, proxy } from "@/proxy";
import {
  createSessionToken,
  SESSION_COOKIE,
  verifySessionToken,
} from "@/server/auth/session";
import {
  isAuthorizedAdminEmail,
  signWaitlistContextCookie,
  upsertGoogleUser,
  verifyWaitlistContextCookie,
  WAITLIST_CONTEXT_COOKIE,
  type UserServicePrismaClient,
} from "@/server/auth/user-service";
import {
  assertGoogleScopesSafe,
  GoogleAuthError,
} from "@/server/jarvis/google/google-auth";

const ORIGINAL_ENV = { ...process.env };
const TEST_SECRET = "0123456789abcdef0123456789abcdef0123456789abcdef";

interface MockUserRow {
  id: string;
  email: string;
  name: string | null;
  avatarUrl: string | null;
  googleSub: string | null;
  role: string;
  status: string;
  onboardingStep: number;
  onboardingCompletedAt: Date | null;
  onboardingAnswersJson: unknown;
  saasWaitlistOptInAt: Date | null;
  lastLoginAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  [key: string]: unknown;
}

function createInMemoryOnboardingPrisma() {
  const users = new Map<string, MockUserRow>();
  const providerSecrets = new Map<string, Record<string, unknown>>();
  const jarvisSettings = new Map<string, Record<string, unknown>>();
  const personaRules: Array<Record<string, unknown>> = [];
  const lifeGoals: Array<Record<string, unknown>> = [];
  const scheduleWindows = new Map<string, Record<string, unknown>>();
  let idSeq = 1;

  const findUserByEmail = (email: string) => {
    for (const u of users.values()) {
      if (u.email === email) return u;
    }
    return null;
  };

  const prismaMock: Record<string, unknown> = {
    user: {
      async findUnique({ where }: { where: { id?: string; email?: string } }) {
        if (where.id) return users.get(where.id) ?? null;
        if (where.email) return findUserByEmail(where.email);
        return null;
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { email: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) {
        const existing = findUserByEmail(where.email);
        if (existing) {
          for (const [k, v] of Object.entries(update)) {
            if (v !== undefined) existing[k] = v;
          }
          existing.updatedAt = new Date();
          return { ...existing };
        }
        const id = `user_${idSeq++}`;
        const row: MockUserRow = {
          id,
          email: String(create.email ?? ""),
          name: (create.name as string | null) ?? null,
          avatarUrl: (create.avatarUrl as string | null) ?? null,
          googleSub: (create.googleSub as string | null) ?? null,
          role: String(create.role ?? "waitlist"),
          status: String(create.status ?? "waitlist"),
          onboardingStep: 1,
          onboardingCompletedAt: null,
          onboardingAnswersJson: null,
          saasWaitlistOptInAt: null,
          lastLoginAt: (create.lastLoginAt as Date | null) ?? null,
          createdAt: new Date(),
          updatedAt: new Date(),
          ...create,
        };
        users.set(id, row);
        return { ...row };
      },
      async update({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) {
        const existing = users.get(where.id);
        if (!existing) throw new Error("User not found");
        Object.assign(existing, data, { updatedAt: new Date() });
        return { ...existing };
      },
    },
    providerSecret: {
      async upsert({
        where,
        create,
        update,
      }: {
        where: {
          provider?: string;
          tenantId_provider?: { tenantId: string; provider: string };
        };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) {
        const prov = where.provider ?? where.tenantId_provider?.provider ?? "";
        const existing = providerSecrets.get(prov);
        const row = existing
          ? { ...existing, ...update }
          : { id: `sec_${idSeq++}`, ...create };
        providerSecrets.set(prov, row);
        return row;
      },
    },
    jarvisSettings: {
      async findUnique({ where }: { where: { id?: string; userId?: string } }) {
        if (where.id) return jarvisSettings.get(where.id) ?? null;
        if (where.userId) {
          for (const row of jarvisSettings.values()) {
            if (row.userId === where.userId) return row;
          }
        }
        return null;
      },
      async updateMany({
        where,
        data,
      }: {
        where: { userId: string | null };
        data: Record<string, unknown>;
      }) {
        let count = 0;
        for (const row of jarvisSettings.values()) {
          if (row.userId === where.userId) {
            Object.assign(row, data);
            count++;
          }
        }
        return { count };
      },
      async upsert({
        where,
        create,
        update,
      }: {
        where: { id?: string; userId?: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) {
        let existing: Record<string, unknown> | undefined;
        if (where.id) existing = jarvisSettings.get(where.id);
        else if (where.userId) {
          for (const row of jarvisSettings.values()) {
            if (row.userId === where.userId) existing = row;
          }
        }
        if (existing) {
          Object.assign(existing, update);
          return { ...existing };
        }
        const key = String(create.id ?? `settings_${idSeq++}`);
        const row = { id: key, ...create };
        jarvisSettings.set(key, row);
        return { ...row };
      },
    },
    resumeDocument: {
      async updateMany() {
        return { count: 0 };
      },
    },
    personaRule: {
      async findMany({
        where,
      }: {
        where?: { userId?: string; isActive?: boolean };
      }) {
        return personaRules.filter(
          (r) =>
            (!where?.userId || r.userId === where.userId) &&
            (where?.isActive === undefined || r.isActive === where.isActive),
        );
      },
      async createMany({ data }: { data: Array<Record<string, unknown>> }) {
        for (const item of data) {
          personaRules.push({ id: `rule_${idSeq++}`, ...item });
        }
        return { count: data.length };
      },
      async updateMany() {
        return { count: 0 };
      },
    },
    lifeGoal: {
      async findMany({
        where,
      }: {
        where?: { userId?: string; status?: string };
      }) {
        return lifeGoals.filter(
          (g) =>
            (!where?.userId || g.userId === where.userId) &&
            (!where?.status || g.status === where.status),
        );
      },
      async createMany({ data }: { data: Array<Record<string, unknown>> }) {
        for (const item of data) {
          lifeGoals.push({ id: `goal_${idSeq++}`, ...item });
        }
        return { count: data.length };
      },
      async updateMany() {
        return { count: 0 };
      },
    },
    jarvisTask: {
      async updateMany() {
        return { count: 0 };
      },
    },
    scheduleWindow: {
      async upsert({
        where,
        create,
        update,
      }: {
        where: {
          name?: string;
          tenantId_name?: { tenantId: string; name: string };
        };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) {
        const winName = where.name ?? where.tenantId_name?.name ?? "";
        const existing = scheduleWindows.get(winName);
        const row = existing
          ? { ...existing, ...update }
          : { id: `win_${idSeq++}`, ...create };
        scheduleWindows.set(winName, row);
        return { ...row };
      },
    },
    async $transaction<T>(
      fn: (tx: UserServicePrismaClient) => Promise<T>,
    ): Promise<T> {
      return fn(prismaMock as unknown as UserServicePrismaClient);
    },
  };

  return {
    prisma: prismaMock as unknown as UserServicePrismaClient,
    stores: {
      users,
      providerSecrets,
      jarvisSettings,
      personaRules,
      lifeGoals,
      scheduleWindows,
    },
  };
}

describe("JARVIS v11.1 Google SSO Gate & Onboarding", () => {
  beforeEach(() => {
    process.env.AUTH_SECRET = TEST_SECRET;
    process.env.ADMIN_EMAIL = "divyesh@example.com, backup@example.com";
    process.env.SAAS_MODE = "false";
    process.env.GOOGLE_CLIENT_ID = "test-client-id";
    process.env.GOOGLE_CLIENT_SECRET = "test-client-secret";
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

  it("builds unified Google OAuth URL without gmail.send scope and blocks forbidden scopes", () => {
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
    assert.equal(scope.includes("https://www.googleapis.com/auth/tasks"), true);
    assert.equal(
      scope.includes("https://www.googleapis.com/auth/drive.file"),
      true,
    );
    assert.equal(scope.includes("gmail.send"), false);

    assert.throws(
      () =>
        assertGoogleScopesSafe([
          "openid",
          "https://www.googleapis.com/auth/gmail.send",
        ]),
      GoogleAuthError,
    );
  });

  it("signs and verifies jarvis_waitlist_ctx cookie and rejects waitlist session tokens", async () => {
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

    const forgedWaitlistJwt = await createSessionToken({
      sub: "user_waitlist_1",
      userId: "user_waitlist_1",
      email: "guest@gmail.com",
      name: "Guest User",
      role: "waitlist",
      status: "waitlist",
      onboardingComplete: false,
    });
    assert.equal(await verifySessionToken(forgedWaitlistJwt), null);
  });

  it("blocks unauthorized email on Google OAuth callback, creates waitlist User without session cookie, and confirms waitlist opt-in", async () => {
    const { prisma, stores } = createInMemoryOnboardingPrisma();
    const state = "state_hex_123";
    const stateCookie = await new SignJWT({
      state,
      codeVerifier: "verifier_abc",
      includeWorkspace: true,
      createdAt: Date.now(),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("600s")
      .sign(new TextEncoder().encode(TEST_SECRET));

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({
            access_token: "ya29.guest",
            expires_in: 3600,
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          sub: "google_sub_guest",
          email: "outsider@gmail.com",
          email_verified: true,
          name: "Outsider",
          picture: "https://example.com/p.png",
        }),
        { status: 200 },
      );
    };

    const req = new NextRequest(
      `http://localhost:3000/api/auth/google/callback?code=auth_code&state=${state}`,
      {
        headers: {
          cookie: `${OAUTH_STATE_COOKIE}=${stateCookie}; ${SESSION_COOKIE}=stale_tok`,
        },
      },
    );

    const res = await handleGoogleOAuthCallback(req, {
      prisma,
      fetchImpl: mockFetch,
      credentials: {
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        refreshToken: null,
      },
      skipRedis: true,
    });

    assert.equal(res.status, 307);
    assert.equal(
      res.headers.get("location"),
      "http://localhost:3000/admin/login?notice=saas_coming_soon",
    );

    // Must NOT issue admin session cookie; must clear it and set waitlist context cookie
    const sessionCookie = res.cookies.get(SESSION_COOKIE);
    assert.equal(sessionCookie?.value ?? "", "");
    const waitlistCookie = res.cookies.get(WAITLIST_CONTEXT_COOKIE)?.value;
    assert.ok(waitlistCookie);

    const savedUsers = Array.from(stores.users.values());
    assert.equal(savedUsers.length, 1);
    assert.equal(savedUsers[0]?.role, "waitlist");
    assert.equal(savedUsers[0]?.status, "waitlist");
    assert.equal(savedUsers[0]?.saasWaitlistOptInAt, null);

    // Confirm waitlist opt-in via verified jarvis_waitlist_ctx cookie
    const confirmRes = await confirmWaitlistOptIn(waitlistCookie, prisma);
    assert.equal(confirmRes.status, 200);
    const confirmJson = (await confirmRes.json()) as {
      ok: boolean;
      email: string;
      saasWaitlistOptInAt: string;
    };
    assert.equal(confirmJson.ok, true);
    assert.equal(confirmJson.email, "outsider@gmail.com");
    assert.ok(confirmJson.saasWaitlistOptInAt);
    const updatedWaitlistUser = stores.users.get(savedUsers[0]!.id);
    assert.ok(updatedWaitlistUser?.saasWaitlistOptInAt instanceof Date);

    // Unverified opt-in fails 401
    const unauthConfirm = await confirmWaitlistOptIn(undefined, prisma);
    assert.equal(unauthConfirm.status, 401);
  });

  it("provisions owner on Google OAuth callback, saves encrypted refresh token, and routes to /admin/onboarding", async () => {
    const { prisma, stores } = createInMemoryOnboardingPrisma();
    const state = "owner_state_hex";
    const stateCookie = await new SignJWT({
      state,
      codeVerifier: "verifier_owner",
      includeWorkspace: true,
      createdAt: Date.now(),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("600s")
      .sign(new TextEncoder().encode(TEST_SECRET));

    const pendingAfter: Array<Promise<void>> = [];
    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({
            access_token: "ya29.owner",
            refresh_token: "1//owner-refresh-token",
            expires_in: 3600,
            scope:
              "openid email profile https://www.googleapis.com/auth/calendar",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          sub: "google_sub_owner",
          email: "Divyesh@Example.com",
          email_verified: true,
          name: "Divyesh Bakaraniya",
          picture: "https://example.com/owner.png",
        }),
        { status: 200 },
      );
    };

    const req = new NextRequest(
      `http://localhost:3000/api/auth/google/callback?code=owner_code&state=${state}`,
      {
        headers: {
          cookie: `${OAUTH_STATE_COOKIE}=${stateCookie}`,
        },
      },
    );

    const res = await handleGoogleOAuthCallback(req, {
      prisma,
      fetchImpl: mockFetch,
      credentials: {
        clientId: "test-client-id",
        clientSecret: "test-client-secret",
        refreshToken: null,
      },
      scheduleAfter: (fn) => {
        pendingAfter.push(fn());
      },
      skipRedis: true,
    });
    await Promise.all(pendingAfter);

    assert.equal(res.status, 307);
    assert.equal(
      res.headers.get("location"),
      "http://localhost:3000/admin/onboarding",
    );

    const sessionToken = res.cookies.get(SESSION_COOKIE)?.value;
    assert.ok(sessionToken);
    const decoded = await verifySessionToken(sessionToken);
    assert.equal(decoded?.role, "owner");
    assert.equal(decoded?.status, "active");
    assert.equal(decoded?.onboardingComplete, false);
    assert.equal(decoded?.email, "divyesh@example.com");

    assert.ok(stores.providerSecrets.has("google_refresh_token"));
    assert.equal(
      stores.jarvisSettings.get("default")?.googleConnectedEmail,
      "divyesh@example.com",
    );
  });

  it("redirects owner OAuth callback from legacy HQ host to APP_HOST Command Deck", async () => {
    const { prisma } = createInMemoryOnboardingPrisma();
    const state = "hq_owner_state";
    const stateCookie = await new SignJWT({
      state,
      codeVerifier: "verifier_hq_owner",
      includeWorkspace: false,
      createdAt: Date.now(),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("600s")
      .sign(new TextEncoder().encode(TEST_SECRET));

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({ access_token: "ya29.hq", expires_in: 3600 }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          sub: "google_sub_hq",
          email: "motion.manager@gmail.com",
          email_verified: true,
          name: "Divyesh",
        }),
        { status: 200 },
      );
    };

    const originalAdminEmail = process.env.ADMIN_EMAIL;
    const originalAppHost = process.env.APP_HOST;
    const originalHqHost = process.env.HQ_HOST;
    const originalPublicHost = process.env.PUBLIC_HOST;
    process.env.ADMIN_EMAIL = "motion.manager@gmail.com";
    process.env.APP_HOST = "jarvis.mezudion.com";
    process.env.PUBLIC_HOST = "divyesh.mezudion.com";
    process.env.HQ_HOST = "hq.mezudion.com";

    try {
      const req = new NextRequest(
        `https://hq.mezudion.com/api/auth/google/callback?code=hq_code&state=${state}`,
        {
          headers: {
            host: "hq.mezudion.com",
            cookie: `${OAUTH_STATE_COOKIE}=${stateCookie}`,
          },
        },
      );

      const pendingAfter: Array<Promise<void>> = [];
      const res = await handleGoogleOAuthCallback(req, {
        prisma,
        fetchImpl: mockFetch,
        credentials: {
          clientId: "test-client-id",
          clientSecret: "test-client-secret",
          refreshToken: null,
        },
        scheduleAfter: (fn) => {
          pendingAfter.push(fn());
        },
        skipRedis: true,
      });
      await Promise.all(pendingAfter);

      assert.equal(res.status, 307);
      assert.equal(
        res.headers.get("location"),
        "https://jarvis.mezudion.com/admin/onboarding",
      );
    } finally {
      if (originalAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
      else process.env.ADMIN_EMAIL = originalAdminEmail;
      if (originalAppHost === undefined) delete process.env.APP_HOST;
      else process.env.APP_HOST = originalAppHost;
      if (originalHqHost === undefined) delete process.env.HQ_HOST;
      else process.env.HQ_HOST = originalHqHost;
      if (originalPublicHost === undefined) delete process.env.PUBLIC_HOST;
      else process.env.PUBLIC_HOST = originalPublicHost;
    }
  });

  it("keeps owner OAuth callback on merged divyesh host after login", async () => {
    const { prisma } = createInMemoryOnboardingPrisma();
    const state = "owner_merged_state";
    const stateCookie = await new SignJWT({
      state,
      codeVerifier: "verifier_owner_merged",
      includeWorkspace: false,
      createdAt: Date.now(),
    })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuedAt()
      .setExpirationTime("600s")
      .sign(new TextEncoder().encode(TEST_SECRET));

    const mockFetch: typeof fetch = async (input) => {
      const url = typeof input === "string" ? input : input.toString();
      if (url.includes("oauth2.googleapis.com/token")) {
        return new Response(
          JSON.stringify({ access_token: "ya29.owner", expires_in: 3600 }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          sub: "google_sub_owner",
          email: "motion.manager@gmail.com",
          email_verified: true,
          name: "Divyesh",
        }),
        { status: 200 },
      );
    };

    const originalAdminEmail = process.env.ADMIN_EMAIL;
    const originalAppHost = process.env.APP_HOST;
    const originalHqHost = process.env.HQ_HOST;
    const originalPublicHost = process.env.PUBLIC_HOST;
    process.env.ADMIN_EMAIL = "motion.manager@gmail.com";
    process.env.APP_HOST = "jarvis.mezudion.com";
    process.env.PUBLIC_HOST = "divyesh.mezudion.com";
    process.env.HQ_HOST = "divyesh.mezudion.com";

    try {
      const req = new NextRequest(
        `https://divyesh.mezudion.com/api/auth/google/callback?code=owner_code&state=${state}`,
        {
          headers: {
            host: "divyesh.mezudion.com",
            cookie: `${OAUTH_STATE_COOKIE}=${stateCookie}`,
          },
        },
      );

      const pendingAfter: Array<Promise<void>> = [];
      const res = await handleGoogleOAuthCallback(req, {
        prisma,
        fetchImpl: mockFetch,
        credentials: {
          clientId: "test-client-id",
          clientSecret: "test-client-secret",
          refreshToken: null,
        },
        scheduleAfter: (fn) => {
          pendingAfter.push(fn());
        },
        skipRedis: true,
      });
      await Promise.all(pendingAfter);

      assert.equal(res.status, 307);
      assert.equal(
        res.headers.get("location"),
        "https://divyesh.mezudion.com/admin/onboarding",
      );
    } finally {
      if (originalAdminEmail === undefined) delete process.env.ADMIN_EMAIL;
      else process.env.ADMIN_EMAIL = originalAdminEmail;
      if (originalAppHost === undefined) delete process.env.APP_HOST;
      else process.env.APP_HOST = originalAppHost;
      if (originalHqHost === undefined) delete process.env.HQ_HOST;
      else process.env.HQ_HOST = originalHqHost;
      if (originalPublicHost === undefined) delete process.env.PUBLIC_HOST;
      else process.env.PUBLIC_HOST = originalPublicHost;
    }
  });

  it("enforces proxy auth bypass for Google/waitlist routes, waitlist rejection, and onboarding redirects", async () => {
    // Public auth routes pass through unauthenticated
    const googleLoginRes = await proxy(
      new NextRequest("http://localhost:3000/api/auth/google/login"),
    );
    assert.equal(googleLoginRes.status, 200);

    const waitlistRes = await proxy(
      new NextRequest("http://localhost:3000/api/auth/waitlist/confirm", {
        method: "POST",
      }),
    );
    assert.equal(waitlistRes.status, 200);

    // Preserves /api/inngest exclusion from proxy matcher
    assert.equal(
      proxyConfig.matcher.some((p) => p.includes("inngest")),
      false,
    );

    // Preserves runner Bearer pass-through
    const runnerRes = await proxy(
      new NextRequest("http://localhost:3000/api/jarvis/jobs/runner/poll", {
        headers: { authorization: "Bearer jvr_test_token" },
      }),
    );
    assert.equal(runnerRes.status, 200);

    // Waitlist role JWT must be rejected by proxy
    const waitlistJwt = await createSessionToken({
      sub: "user_w",
      userId: "user_w",
      email: "guest@gmail.com",
      name: "Guest",
      role: "waitlist",
      status: "waitlist",
      onboardingComplete: false,
    });
    const blockedRes = await proxy(
      new NextRequest("http://localhost:3000/admin/chat", {
        headers: { cookie: `${SESSION_COOKIE}=${waitlistJwt}` },
      }),
    );
    assert.equal(blockedRes.status, 307);
    assert.equal(
      blockedRes.headers.get("location")?.includes("/admin/login"),
      true,
    );

    // Incomplete onboarding redirects to /admin/onboarding
    const incompleteToken = await createSessionToken({
      sub: "user_1",
      userId: "user_1",
      email: "divyesh@example.com",
      name: "Divyesh",
      role: "owner",
      status: "active",
      onboardingComplete: false,
    });
    const incompleteRes = await proxy(
      new NextRequest("http://localhost:3000/admin/chat", {
        headers: { cookie: `${SESSION_COOKIE}=${incompleteToken}` },
      }),
    );
    assert.equal(incompleteRes.status, 307);
    assert.equal(
      incompleteRes.headers.get("location")?.includes("/admin/onboarding"),
      true,
    );

    // Completed onboarding redirects away from /admin/onboarding unless rerun=1
    const completeToken = await createSessionToken({
      sub: "user_1",
      userId: "user_1",
      email: "divyesh@example.com",
      name: "Divyesh",
      role: "owner",
      status: "active",
      onboardingComplete: true,
    });
    const resNormal = await proxy(
      new NextRequest("http://localhost:3000/admin/onboarding", {
        headers: { cookie: `${SESSION_COOKIE}=${completeToken}` },
      }),
    );
    assert.equal(resNormal.status, 307);
    assert.equal(
      resNormal.headers.get("location")?.includes("/admin/chat"),
      true,
    );

    const resRerun = await proxy(
      new NextRequest("http://localhost:3000/admin/onboarding?rerun=1", {
        headers: { cookie: `${SESSION_COOKIE}=${completeToken}` },
      }),
    );
    assert.equal(resRerun.status, 200);
  });

  it("atomically commits onboarding profile, updates onboardingCompletedAt, refreshes JWT, and dispatches self_trainer", async () => {
    const { prisma, stores } = createInMemoryOnboardingPrisma();
    const owner = await upsertGoogleUser(
      {
        email: "divyesh@example.com",
        name: "Divyesh Bakaraniya",
        googleSub: "sub_1",
      },
      { isOwner: true, isActiveAccess: true },
      prisma,
    );

    const dispatchedJobs: string[] = [];
    const pendingAfter: Array<Promise<void>> = [];

    const draft = buildDeterministicOnboardingDraft(
      [
        {
          question: "Q1",
          answer: "Call me Boss, ultra-concise bullets",
        },
        {
          question: "Q2",
          answer: "Ship JARVIS v11.1 SaaS launch",
        },
        {
          question: "Q3",
          answer: "9 AM - 6 PM with morning briefing",
        },
        {
          question: "Q4",
          answer: "Proactively nudge me after 2 days",
        },
        {
          question: "Q5",
          answer: "No fluff or corporate disclaimers",
        },
      ],
      "Divyesh",
    );

    assert.equal(draft.preferredAddress, "Boss");
    assert.equal(draft.initialGoals[0]?.title, "Ship JARVIS v11.1 SaaS launch");
    assert.ok(
      draft.scheduleWindows.some((w) => w.title === "Morning Briefing"),
    );

    const res = await completeOnboardingForSession(
      {
        sub: owner.id,
        userId: owner.id,
        email: owner.email,
        name: owner.name ?? "Divyesh",
        role: "owner",
        status: "active",
        onboardingComplete: false,
      },
      {
        ...draft,
        history: [{ question: "Q1", answer: "Call me Boss" }],
      },
      {
        prisma,
        skipHotCache: true,
        scheduleAfter: (fn) => {
          pendingAfter.push(fn());
        },
        dispatchJobFn: (async (jobType) => {
          dispatchedJobs.push(jobType);
          return {
            ok: true,
            dispatched: true,
            jobType,
            engine: "manual",
            eventName: null,
            failoverReason: null,
            usage: {
              monthKey: "2026-12",
              redisKey: "test",
              usedSteps: 0,
              limit: 50000,
              failoverThreshold: 42500,
              percentUsed: 0,
              overFailoverLimit: false,
              configured: false,
            },
          };
        }) as typeof import("@/server/jarvis/jobs/execution-router").dispatchJarvisJob,
      },
    );
    await Promise.all(pendingAfter);

    assert.equal(res.status, 200);
    const json = (await res.json()) as { ok: boolean; redirectTo: string };
    assert.equal(json.ok, true);
    assert.equal(json.redirectTo, "/admin/chat?welcome=1");

    const updatedUser = stores.users.get(owner.id);
    assert.equal(updatedUser?.onboardingStep, 3);
    assert.ok(updatedUser?.onboardingCompletedAt instanceof Date);
    assert.equal(
      stores.jarvisSettings.get("default")?.preferredAddress,
      "Boss",
    );
    assert.ok(stores.personaRules.length >= 3);
    assert.equal(stores.lifeGoals.length, 1);
    assert.ok(stores.scheduleWindows.has("Core Deep Work"));
    assert.ok(stores.scheduleWindows.has("Morning Briefing"));
    assert.deepEqual(dispatchedJobs, ["self_trainer"]);

    const refreshedCookie = res.cookies.get(SESSION_COOKIE)?.value;
    assert.ok(refreshedCookie);
    const refreshedSession = await verifySessionToken(refreshedCookie);
    assert.equal(refreshedSession?.onboardingComplete, true);
  });
});
