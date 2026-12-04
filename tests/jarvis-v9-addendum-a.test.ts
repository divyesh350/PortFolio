/**
 * @file jarvis-v9-addendum-a.test.ts
 * @description Database-free checks for JARVIS v9.1 Addendum A: masked Browserless
 *              secrets, two-step apply approval, human gates, Places labels, and
 *              live URL redaction.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  ANSWER_DRAFT_MODEL_OPTIONS,
  draftApplyAnswers,
} from "../src/server/jarvis/browser/answer-drafter";
import { proposeBrowserApplication } from "../src/server/jarvis/browser/apply-proposal";
import {
  getBrowserlessKeyStatus,
  saveBrowserlessSecret,
  testBrowserlessToken,
  BROWSERLESS_TOKEN_KIND,
} from "../src/server/jarvis/browser/browserless-secret-service";
import {
  CAPTCHA_SOLVER_ENABLED,
  detectHumanGate,
  humanHandoffVerified,
} from "../src/server/jarvis/browser/human-gate";
import {
  assertTextHasNoLiveUrl,
  buildBrowserWatchNotice,
  omitBrowserSecrets,
  storeLiveUrl,
} from "../src/server/jarvis/browser/live-url";
import { isHostAllowedForSession } from "../src/server/jarvis/browser/navigation-policy";
import { isBrowserSessionExpired } from "../src/server/jarvis/browser/session-machine";
import { createQueuedBrowserSession } from "../src/server/jarvis/browser/session-service";
import {
  evaluateApplyPolicy,
  normalizeBrowserSiteConfig,
  shouldAutoPauseSite,
  validateSiteConfigSave,
} from "../src/server/jarvis/browser/site-policy";
import { summarizeBrowserUsage } from "../src/server/jarvis/browser/usage";
import { redactSecrets } from "../src/server/jarvis/redaction";
import {
  buildPlacesFieldMask,
  choosePlacesAuth,
  searchPlaces,
  websiteOnGoogleLabel,
} from "../src/server/jarvis/places/places-service";

const SECRET = "0123456789abcdef0123456789abcdef";

describe("JARVIS v9.1 Addendum A", () => {
  it("stores a Browserless token encrypted and only returns the last four", async () => {
    const previous = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = SECRET;
    const rows = new Map<string, { lastFour: string; ciphertext: string }>();
    const prisma = {
      providerSecret: {
        findMany: async () =>
          [...rows.entries()].map(([provider, row]) => ({
            provider,
            lastFour: row.lastFour,
            ciphertext: row.ciphertext,
            iv: "iv",
            authTag: "tag",
          })),
        upsert: async (args: {
          where: { provider: string };
          create: { lastFour: string; ciphertext: string };
        }) => {
          rows.set(args.where.provider, {
            lastFour: args.create.lastFour,
            ciphertext: args.create.ciphertext,
          });
        },
      },
    };
    const token = "browserless-token-value-1234";
    await saveBrowserlessSecret(BROWSERLESS_TOKEN_KIND, token, prisma as never);
    const status = await getBrowserlessKeyStatus(prisma as never);
    assert.equal(status.token.lastFour, "1234");
    assert.notEqual(status.token.lastFour, token);
    assert.equal(JSON.stringify(status).includes(token), false);
    process.env.AUTH_SECRET = previous;
  });

  it("fails a bad Browserless test without marking it verified", async () => {
    const result = await testBrowserlessToken({
      token: "bad-token-value",
      region: "lon",
      fetchImpl: async () => new Response("no", { status: 401 }),
    });
    assert.equal(result.ok, false);
    assert.match(result.detail, /marked verified/i);
    assert.equal(result.detail.includes("bad-token-value"), false);
  });

  it("queues an apply plan and does not open a browser session", async () => {
    let createdSession = false;
    const prisma = {
      browserSiteConfig: {
        findMany: async () => [
          normalizeBrowserSiteConfig("ats", {
            site: "ats",
            mode: "auto_with_review",
            dailyCap: 5,
            provider: "browserless",
            profileName: null,
            riskAckAt: null,
            autoPausedAt: null,
            autoPauseReason: null,
          }),
        ],
      },
      browserSession: {
        count: async () => 0,
        findMany: async () => [],
        create: async () => {
          createdSession = true;
          throw new Error("browser opened too early");
        },
      },
      jarvisProposal: {
        updateMany: async () => ({ count: 0 }),
        findFirst: async () => null,
        create: async (args: {
          data: { summary: string; kind: string; payload: unknown };
        }) => ({
          id: "prop_plan",
          source: "chat",
          kind: args.data.kind,
          summary: args.data.summary,
          payload: args.data.payload,
          payloadHash: "hash",
          status: "pending",
          expiresAt: new Date(Date.now() + 1000),
          resolvedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        }),
      },
    };
    const result = await proposeBrowserApplication(
      {
        sourceUrl: "https://boards.greenhouse.io/acme/jobs/1",
        company: "Acme",
        role: "Engineer",
      },
      { prisma },
    );
    assert.equal(result.proposed, true);
    assert.equal(createdSession, false);
    if (result.proposed)
      assert.equal(result.proposal.kind, "browser_apply_plan");
  });

  it("creates a queued session only when the plan is approved", async () => {
    const previousDb = process.env.DATABASE_URL;
    delete process.env.DATABASE_URL;
    const saved: { status: string; body: string } = { status: "", body: "" };
    const prisma = {
      browserSession: {
        create: async (args: { data: { status: string } }) => {
          saved.status = args.data.status;
          saved.body = JSON.stringify(args.data);
          return {
            id: "sess_1",
            ...args.data,
            startedAt: new Date(),
            updatedAt: new Date(),
          };
        },
      },
    };
    await createQueuedBrowserSession(
      {
        site: "ats",
        provider: "browserless",
        sourceUrl: "https://boards.greenhouse.io/acme/jobs/1",
        mode: "auto_with_review",
        answers: { email: "divyesh@example.com" },
      },
      "prop_plan",
      prisma as never,
    );
    assert.equal(saved.status, "queued");
    assert.equal(saved.body.includes("liveURL"), false);
    if (previousDb) process.env.DATABASE_URL = previousDb;
  });

  it("stops for captcha and otp without a solver", () => {
    assert.equal(CAPTCHA_SOLVER_ENABLED, false);
    assert.equal(
      detectHumanGate({ bodyText: "Please verify you are human" }),
      "captcha",
    );
    assert.equal(
      detectHumanGate({ bodyText: "Enter the OTP sent to your phone" }),
      "otp",
    );
    assert.equal(
      humanHandoffVerified({
        url: "https://jobs.example.com/login",
        bodyText: "Log in",
      }),
      false,
    );
  });

  it("blocks off-domain navigation and a used daily cap", () => {
    assert.equal(
      isHostAllowedForSession("https://evil.example/phish", ["greenhouse.io"]),
      false,
    );
    assert.equal(
      isHostAllowedForSession("https://boards.greenhouse.io/acme", [
        "greenhouse.io",
      ]),
      true,
    );
    const decision = evaluateApplyPolicy({
      rawUrl: "https://boards.greenhouse.io/acme/jobs/1",
      settings: {
        browserKillSwitch: false,
        browserMonthlyUnitCap: 100,
        browserSessionMinutes: 10,
      },
      sites: [
        normalizeBrowserSiteConfig("ats", {
          site: "ats",
          mode: "assist",
          dailyCap: 2,
          provider: "browserless",
          profileName: null,
          riskAckAt: null,
          autoPausedAt: null,
          autoPauseReason: null,
        }),
      ],
      sessionsStartedToday: 2,
      unitsUsedThisMonth: 0,
    });
    assert.equal(decision.ok, false);
    assert.match(decision.reason || "", /daily cap/i);
  });

  it("refuses LinkedIn auto-apply and Naukri without a risk acknowledgement", () => {
    const linkedin = validateSiteConfigSave({
      site: "linkedin",
      mode: "auto_with_review",
      dailyCap: 3,
      provider: "local",
      riskAcknowledged: true,
    });
    assert.equal(linkedin.ok, false);
    const naukri = validateSiteConfigSave({
      site: "naukri",
      mode: "assist",
      dailyCap: 5,
      provider: "local",
      riskAcknowledged: false,
    });
    assert.equal(naukri.ok, false);
  });

  it("keeps live URLs out of stored payloads, notices, and redacted logs", async () => {
    const redis = new Map<string, string>();
    await storeLiveUrl(
      {
        get: async (key) => redis.get(key) ?? null,
        set: async (key, value) => {
          redis.set(key, value);
        },
        del: async () => undefined,
      },
      "sess_1",
      "https://production-lon.browserless.io/live/secret",
      60,
    );
    const stored = omitBrowserSecrets({
      status: "needs_human",
      liveURL: "https://production-lon.browserless.io/live/secret",
      note: "paused",
    });
    assert.equal(JSON.stringify(stored).includes("browserless.io"), false);
    const notice = buildBrowserWatchNotice({
      site: "ats",
      status: "needs_human",
      summary: "Paused for login.",
    });
    assert.equal(notice.includes("http"), false);
    assert.throws(() =>
      assertTextHasNoLiveUrl(
        "see https://production-lon.browserless.io/live/abc",
      ),
    );
    assert.match(
      redactSecrets(
        "open https://production-lon.browserless.io/live/abc?token=secret",
      ),
      /REDACTED_LIVE_URL/,
    );
  });

  it("searches Places with a key and labels a missing website without calling it verified", async () => {
    const auth = choosePlacesAuth({
      mode: "api_key",
      apiKey: "places-key",
      accessToken: null,
      projectId: null,
    });
    assert.equal(auth.kind, "api_key");
    const auto = choosePlacesAuth({
      mode: "auto",
      apiKey: null,
      accessToken: "token",
      projectId: "project",
    });
    assert.equal(auto.kind, "oauth");
    const setup = choosePlacesAuth({
      mode: "oauth",
      apiKey: "places-key",
      accessToken: null,
      projectId: null,
    });
    assert.equal(setup.kind, "setup");
    assert.equal(buildPlacesFieldMask("test"), "places.id");
    assert.equal(buildPlacesFieldMask("search").includes(" "), false);
    assert.equal(websiteOnGoogleLabel(null), "No website on Google");
    assert.equal(
      websiteOnGoogleLabel("https://cafe.example"),
      "Website on Google",
    );

    const payload = await searchPlaces(
      { textQuery: "cafes", requireNoWebsite: true, pageSize: 2, maxPages: 1 },
      {
        resolveAuth: async () => ({ kind: "api_key", apiKey: "places-key" }),
        fetchImpl: async (_url, init) => {
          const headers = new Headers(init?.headers);
          assert.equal(headers.get("X-Goog-Api-Key"), "places-key");
          assert.equal(headers.has("Authorization"), false);
          return Response.json({
            places: [
              {
                id: "with-site",
                displayName: { text: "Site Cafe" },
                formattedAddress: "Indiranagar",
                websiteUri: "https://sitecafe.example",
              },
              {
                id: "no-site",
                displayName: { text: "Corner Cafe" },
                formattedAddress: "Indiranagar",
              },
            ],
          });
        },
      },
    );
    assert.equal(payload.status, "ok");
    assert.equal(payload.results.length, 1);
    assert.equal(payload.results[0]?.websiteLabel, "No website on Google");
    assert.equal(
      JSON.stringify(payload).toLowerCase().includes("verified no website"),
      false,
    );

    const empty = await searchPlaces(
      { textQuery: "none", requireNoWebsite: true },
      {
        resolveAuth: async () => ({ kind: "api_key", apiKey: "places-key" }),
        fetchImpl: async () => Response.json({ places: [] }),
      },
    );
    assert.equal(empty.status, "empty");
    assert.ok(empty.message);
  });

  it("expires a session at the configured minute and drafts answers on a write-safe path", async () => {
    const started = new Date("2026-12-03T10:00:00Z");
    assert.equal(
      isBrowserSessionExpired(started, 10, new Date("2026-12-03T10:09:00Z")),
      false,
    );
    assert.equal(
      isBrowserSessionExpired(started, 10, new Date("2026-12-03T10:10:00Z")),
      true,
    );
    assert.equal(ANSWER_DRAFT_MODEL_OPTIONS.requireWriteSafe, true);
    const drafted = await draftApplyAnswers(
      { company: "Acme", questions: ["Are you authorized to work in India?"] },
      {
        complete: async () =>
          JSON.stringify({
            answers: { email: "divyesh@example.com" },
            unknownQuestions: ["Are you authorized to work in India?"],
          }),
      },
    );
    assert.equal(drafted.writeSafe, true);
    assert.equal(drafted.unknownQuestions.length, 1);
    assert.equal(shouldAutoPauseSite(["blocked", "blocked"]), true);
    const usage = summarizeBrowserUsage(
      [
        { site: "ats", status: "submitted", unitsEstimate: 20 },
        { site: "ats", status: "failed", unitsEstimate: 10 },
      ],
      "2026-12",
    );
    assert.equal(usage.sessions, 2);
    assert.equal(usage.successRate, 0.5);
  });
});
