/**
 * @file jarvis-v8-m3.test.ts
 * @description Comprehensive unit tests for JARVIS v8 Milestone 3 (Google Calendar & Gmail Workspace):
 *              - M3.1: Secret isolation outside AI_PROVIDERS, AES-256-GCM credential vault,
 *                      HS256 CSRF OAuth state, strict scope/endpoint send-block guardrails,
 *                      Redis access-token cache (3000s TTL), 401 refresh retry, and disconnect.
 *              - M3.2: Google Calendar CRUD + proposal-gated delete + JARVIS OS secondary
 *                      calendar ScheduleWindow sync; Gmail read/draft-only search, 4000-char
 *                      secret-redacted thread reads, gmail_open_draft ActionChip emission,
 *                      and Morning Briefing enrichment with soft-fail when disconnected.
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - google-auth, calendar-service, gmail-service, provider-secret-service
 * - proposal-repository, tool-orchestrator, briefing-dispatcher
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { executeCronDispatcher } from "../src/server/jarvis/briefing-dispatcher";
import {
  createCalendarEvent,
  listCalendarEvents,
  proposeDeleteCalendarEvent,
  syncScheduleWindowsToGoogleCalendar,
  updateCalendarEvent,
} from "../src/server/jarvis/google/calendar-service";
import {
  createGmailDraft,
  extractEmailActionItems,
  readEmailThread,
  searchEmails,
} from "../src/server/jarvis/google/gmail-service";
import {
  assertGoogleRequestUrlAllowed,
  assertGoogleScopesSafe,
  buildGoogleConsentUrl,
  clearGoogleWorkspaceCredentials,
  createGoogleOAuthState,
  exchangeGoogleCodeForTokens,
  getGoogleAccessToken,
  GOOGLE_ACCESS_TOKEN_CACHE_KEY,
  GOOGLE_SECRET_KINDS,
  googleAuthorizedFetch,
  GoogleAuthError,
  saveGoogleClientCredentials,
  verifyGoogleOAuthState,
  type GoogleRedisClient,
} from "../src/server/jarvis/google/google-auth";
import { approveProposal } from "../src/server/jarvis/proposal-repository";
import { AI_PROVIDERS } from "../src/server/jarvis/provider-secret-service";
import {
  dispatchTool,
  type ToolExecutionContext,
} from "../src/server/jarvis/tool-orchestrator";

const TEST_SECRET = "0123456789abcdef0123456789abcdef";

function createTestRedis(): GoogleRedisClient & {
  store: Map<string, { val: string; ex?: number }>;
} {
  const store = new Map<string, { val: string; ex?: number }>();
  return {
    store,
    set: async (key: string, value: string, opts?: { ex?: number }) => {
      store.set(key, { val: value, ex: opts?.ex });
      return "OK";
    },
    mget: async <TData extends unknown[] = unknown[]>(...keys: string[]) =>
      keys.map((k) => store.get(k)?.val ?? null) as unknown as TData,
    del: async (...keys: string[]) => {
      let count = 0;
      for (const k of keys) {
        if (store.delete(k)) count++;
      }
      return count;
    },
  };
}

function createGoogleMockPrisma() {
  const secrets = new Map<
    string,
    {
      provider: string;
      ciphertext: string;
      iv: string;
      authTag: string;
      lastFour: string;
      updatedAt: Date;
    }
  >();
  let settingsRow: Record<string, unknown> = {
    id: "singleton",
    activeVoiceProvider: "murf",
    activeVoiceId: "Gordon",
    orchestrationMode: "auto",
    maxParallelAgents: 3,
    ragTopK: 8,
    preferredAddress: null,
    googleCalendarSyncId: null,
    googleConnectedEmail: null,
  };
  const proposals: Array<Record<string, unknown>> = [];

  const prisma = {
    providerSecret: {
      findMany: async ({ where }: { where: { provider: { in: string[] } } }) =>
        Array.from(secrets.values()).filter((r) =>
          where.provider.in.includes(r.provider),
        ),
      findUnique: async () => null,
      upsert: async ({
        where,
        update,
        create,
      }: {
        where: { provider: string };
        update: {
          ciphertext: string;
          iv: string;
          authTag: string;
          lastFour: string;
        };
        create: {
          provider: string;
          ciphertext: string;
          iv: string;
          authTag: string;
          lastFour: string;
        };
      }) => {
        const next = {
          provider: where.provider,
          ...(secrets.has(where.provider) ? update : create),
          updatedAt: new Date(),
        };
        secrets.set(where.provider, next);
        return next;
      },
      deleteMany: async ({
        where,
      }: {
        where: { provider: { in: string[] } };
      }) => {
        let count = 0;
        for (const p of where.provider.in) {
          if (secrets.delete(p)) count++;
        }
        return { count };
      },
    },
    jarvisSettings: {
      findUnique: async () => settingsRow,
      upsert: async ({ update }: { update: Record<string, unknown> }) => {
        settingsRow = { ...settingsRow, ...update };
        return settingsRow;
      },
    },
    jarvisProposal: {
      findUnique: async ({ where }: { where: { id: string } }) =>
        proposals.find((p) => p.id === where.id) ?? null,
      findFirst: async () => null,
      findMany: async () => proposals,
      create: async ({ data }: { data: Record<string, unknown> }) => {
        const row = {
          id: `prop_g_${proposals.length + 1}`,
          ...data,
          resolvedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        proposals.push(row);
        return row;
      },
      update: async ({
        where,
        data,
      }: {
        where: { id: string };
        data: Record<string, unknown>;
      }) => {
        const idx = proposals.findIndex((p) => p.id === where.id);
        proposals[idx] = { ...proposals[idx]!, ...data };
        return proposals[idx]!;
      },
      updateMany: async ({
        where,
        data,
      }: {
        where: { id?: string; status?: string };
        data: Record<string, unknown>;
      }) => {
        const idx = proposals.findIndex(
          (p) => p.id === where.id && p.status === where.status,
        );
        if (idx === -1) return { count: 0 };
        proposals[idx] = { ...proposals[idx]!, ...data };
        return { count: 1 };
      },
    },
    $transaction: async <T>(fn: (tx: unknown) => Promise<T>) => fn(prisma),
  };

  return { prisma, secrets, getSettings: () => settingsRow, proposals };
}

describe("JARVIS v8 M3.1: Google OAuth2 Vault, Scopes, CSRF State & Redis Access Token", () => {
  it("keeps Google secrets strictly outside AI_PROVIDERS and enforces zero send-scope/endpoint", async () => {
    for (const kind of GOOGLE_SECRET_KINDS) {
      assert.equal((AI_PROVIDERS as readonly string[]).includes(kind), false);
    }

    assert.throws(
      () =>
        assertGoogleScopesSafe(["https://www.googleapis.com/auth/gmail.send"]),
      GoogleAuthError,
    );
    assert.throws(
      () => assertGoogleScopesSafe(["https://mail.google.com/"]),
      GoogleAuthError,
    );
    assert.throws(
      () =>
        buildGoogleConsentUrl({
          clientId: "cid_1",
          redirectUri: "https://example.com/cb",
          state: "st_1",
          scopes: ["https://www.googleapis.com/auth/gmail.send"],
        }),
      GoogleAuthError,
    );
    assert.throws(
      () =>
        assertGoogleRequestUrlAllowed(
          "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
        ),
      GoogleAuthError,
    );

    const consent = buildGoogleConsentUrl({
      clientId: "cid_1",
      redirectUri: "https://example.com/cb",
      state: "st_123",
    });
    assert.ok(consent.includes("gmail.modify"));
    assert.ok(!consent.includes("gmail.send"));

    const state = await createGoogleOAuthState("admin_1", TEST_SECRET);
    const verified = await verifyGoogleOAuthState(state, TEST_SECRET);
    assert.equal(verified?.sub, "admin_1");
    assert.equal(
      await verifyGoogleOAuthState("tampered.jwt.token", TEST_SECRET),
      null,
    );
  });

  it("encrypts OAuth credentials, caches 3000s access tokens in Redis, retries 401 once, and disconnects cleanly", async () => {
    const prevAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = TEST_SECRET;

    try {
      const { prisma, secrets, getSettings } = createGoogleMockPrisma();
      const redis = createTestRedis();

      const saved = await saveGoogleClientCredentials(
        {
          clientId: "123456.apps.googleusercontent.com",
          clientSecret: "GOCSPX-super-secret-value",
        },
        { prisma: prisma as never },
      );
      assert.equal(saved.credentialsConfigured, true);
      assert.equal(saved.connected, false);
      assert.equal(saved.clientIdLastFour, ".com");
      assert.ok(!JSON.stringify(saved).includes("GOCSPX-super-secret-value"));

      let exchangeCount = 0;
      const exchangeRes = await exchangeGoogleCodeForTokens({
        code: "auth_code_1",
        redirectUri: "https://app.test/callback",
        prisma: prisma as never,
        redis,
        fetchImpl: async (url) => {
          const u = String(url);
          if (u.includes("oauth2.googleapis.com/token")) {
            exchangeCount++;
            return new Response(
              JSON.stringify({
                access_token: "access_tok_1",
                refresh_token: "refresh_tok_1",
                scope:
                  "https://www.googleapis.com/auth/calendar https://www.googleapis.com/auth/gmail.modify",
              }),
              { status: 200 },
            );
          }
          return new Response(JSON.stringify({ email: "divyesh@gmail.com" }), {
            status: 200,
          });
        },
      });
      assert.equal(exchangeCount, 1);
      assert.equal(exchangeRes.connectedEmail, "divyesh@gmail.com");
      assert.equal(getSettings().googleConnectedEmail, "divyesh@gmail.com");
      assert.equal(
        redis.store.get(GOOGLE_ACCESS_TOKEN_CACHE_KEY)?.val,
        "access_tok_1",
      );
      assert.equal(redis.store.get(GOOGLE_ACCESS_TOKEN_CACHE_KEY)?.ex, 3000);

      // Cached access token avoids refresh HTTP calls
      let refreshCalls = 0;
      const cachedTok = await getGoogleAccessToken({
        prisma: prisma as never,
        redis,
        fetchImpl: async () => {
          refreshCalls++;
          return new Response(
            JSON.stringify({ access_token: "access_tok_2" }),
            {
              status: 200,
            },
          );
        },
      });
      assert.equal(cachedTok, "access_tok_1");
      assert.equal(refreshCalls, 0);

      // 401 triggers cache clear + single refresh retry inside googleAuthorizedFetch
      let apiAttempts = 0;
      const apiRes = await googleAuthorizedFetch(
        "https://www.googleapis.com/calendar/v3/users/me/calendarList",
        { method: "GET" },
        {
          prisma: prisma as never,
          redis,
          fetchImpl: async (url) => {
            const u = String(url);
            if (u.includes("oauth2.googleapis.com/token")) {
              refreshCalls++;
              return new Response(
                JSON.stringify({ access_token: "access_tok_refreshed" }),
                { status: 200 },
              );
            }
            apiAttempts++;
            if (apiAttempts === 1) {
              return new Response("unauthorized", { status: 401 });
            }
            return new Response(JSON.stringify({ items: [] }), { status: 200 });
          },
        },
      );
      assert.equal(apiRes.status, 200);
      assert.equal(apiAttempts, 2);
      assert.equal(refreshCalls, 1);
      assert.equal(
        redis.store.get(GOOGLE_ACCESS_TOKEN_CACHE_KEY)?.val,
        "access_tok_refreshed",
      );

      // Runtime guardrail refuses /messages/send even before fetching
      await assert.rejects(
        () =>
          googleAuthorizedFetch(
            "https://gmail.googleapis.com/gmail/v1/users/me/messages/send",
            { method: "POST" },
            { prisma: prisma as never, redis },
          ),
        GoogleAuthError,
      );

      // Disconnect removes refresh token & connectedEmail while keeping clientId/secret
      const afterDisconnect = await clearGoogleWorkspaceCredentials({
        scope: "connection",
        prisma: prisma as never,
        redis,
        fetchImpl: async () => new Response("{}", { status: 200 }),
      });
      assert.equal(afterDisconnect.connected, false);
      assert.equal(afterDisconnect.credentialsConfigured, true);
      assert.equal(secrets.has("google_refresh_token"), false);
      assert.equal(redis.store.has(GOOGLE_ACCESS_TOKEN_CACHE_KEY), false);
    } finally {
      process.env.AUTH_SECRET = prevAuth;
    }
  });
});

describe("JARVIS v8 M3.2: Google Calendar CRUD/Sync, Gmail Read/Draft & Morning Briefing Enrichment", () => {
  it("lists/creates/updates calendar events, gates deletes behind JarvisProposal, and syncs JARVIS OS calendar", async () => {
    const prevAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = TEST_SECRET;

    try {
      const { prisma, getSettings } = createGoogleMockPrisma();
      const redis = createTestRedis();
      await redis.set(GOOGLE_ACCESS_TOKEN_CACHE_KEY, "tok_cal", { ex: 3000 });
      await saveGoogleClientCredentials(
        { clientId: "cid_cal", clientSecret: "sec_cal" },
        { prisma: prisma as never },
      );
      await exchangeGoogleCodeForTokens({
        code: "code_cal",
        redirectUri: "https://app.test/cb",
        prisma: prisma as never,
        redis,
        fetchImpl: async (url) =>
          String(url).includes("oauth2.googleapis.com/token")
            ? new Response(
                JSON.stringify({
                  access_token: "tok_cal",
                  refresh_token: "rt_cal",
                }),
                { status: 200 },
              )
            : new Response(JSON.stringify({ email: "divyesh@test.dev" }), {
                status: 200,
              }),
      });

      const events = [
        {
          id: "ev_dentist_1",
          summary: "Dentist Checkup",
          start: { dateTime: "2026-12-01T17:00:00+05:30" },
          end: { dateTime: "2026-12-01T18:00:00+05:30" },
        },
      ];
      let deleteHttpCalled = 0;

      const fetchImpl: typeof fetch = async (url, init) => {
        const u = String(url);
        const method = (init?.method || "GET").toUpperCase();
        if (u.includes("oauth2.googleapis.com/token")) {
          return new Response(
            JSON.stringify({ access_token: "tok_cal_refreshed" }),
            { status: 200 },
          );
        }
        if (u.endsWith("/users/me/calendarList?maxResults=50")) {
          return new Response(JSON.stringify({ items: [] }), { status: 200 });
        }
        if (u.endsWith("/calendars") && method === "POST") {
          return new Response(
            JSON.stringify({ id: "jarvis_os_cal_99", summary: "JARVIS OS" }),
            { status: 200 },
          );
        }
        if (u.includes("/events/ev_dentist_1") && method === "PATCH") {
          const patch = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          events[0] = { ...events[0]!, ...(patch as object) } as never;
          return new Response(JSON.stringify(events[0]), { status: 200 });
        }
        if (u.includes("/events/ev_dentist_1") && method === "DELETE") {
          deleteHttpCalled++;
          return new Response(null, { status: 204 });
        }
        if (u.includes("/events?") && method === "GET") {
          if (u.includes("privateExtendedProperty")) {
            return new Response(JSON.stringify({ items: [] }), { status: 200 });
          }
          return new Response(JSON.stringify({ items: events }), {
            status: 200,
          });
        }
        if (u.endsWith("/events") && method === "POST") {
          const body = JSON.parse(String(init?.body)) as Record<
            string,
            unknown
          >;
          const created = {
            id: `ev_created_${events.length + 1}`,
            summary: String(body.summary),
            start: body.start,
            end: body.end,
          };
          events.push(created as never);
          return new Response(JSON.stringify(created), { status: 200 });
        }
        return new Response("{}", { status: 200 });
      };

      const deps = {
        prisma: {
          ...prisma,
          scheduleWindow: {
            findMany: async () => [
              {
                id: "win_1",
                name: "Morning Briefing",
                kind: "briefing",
                weekdays: ["mon", "wed", "fri"],
                startTime: "08:00",
                endTime: "08:30",
                voiceBriefing: false,
                isActive: true,
              },
            ],
          },
        } as never,
        redis,
        fetchImpl,
        now: new Date("2026-12-01T07:00:00+05:30"),
      };

      const listed = await listCalendarEvents({ daysAhead: 7 }, deps);
      assert.equal(listed.length, 1);
      assert.match(listed[0]!.startIst, /IST/);

      const created = await createCalendarEvent(
        { summary: "Architecture Sync", startIso: "2026-12-02T11:00:00" },
        deps,
      );
      assert.equal(created.event.summary, "Architecture Sync");

      const updated = await updateCalendarEvent(
        { eventQueryOrId: "dentist", summary: "Dentist Follow-up" },
        deps,
      );
      assert.equal(updated.ok, true);
      if (updated.ok) {
        assert.equal(updated.event.summary, "Dentist Follow-up");
      }

      // Proposal gating for deletion
      const proposed = await proposeDeleteCalendarEvent(
        { eventQueryOrId: "dentist follow", reason: "Rescheduled" },
        deps,
      );
      assert.equal(proposed.proposed, true);
      assert.equal(
        deleteHttpCalled,
        0,
        "DELETE MUST NOT run before proposal approval",
      );

      const oldFetch = globalThis.fetch;
      globalThis.fetch = fetchImpl;
      try {
        if (proposed.proposed) {
          const approved = await approveProposal(proposed.proposal.id, {
            prisma: prisma as never,
            now: new Date("2026-12-01T08:00:00+05:30"),
          });
          assert.equal(approved.ok, true, approved.message);
        }
      } finally {
        globalThis.fetch = oldFetch;
      }

      // Note: approveProposal's executeApprovedDeleteCalendarEvent fetched access token cleanly via prisma & refresh_token
      assert.equal(deleteHttpCalled, 1);

      const syncRes = await syncScheduleWindowsToGoogleCalendar(deps);
      assert.equal(syncRes.calendarId, "jarvis_os_cal_99");
      assert.equal(syncRes.syncedCount, 1);
      assert.equal(getSettings().googleCalendarSyncId, "jarvis_os_cal_99");
    } finally {
      process.env.AUTH_SECRET = prevAuth;
    }
  });

  it("reads & redacts Gmail threads (<= 4000 chars), creates draft-only links with ActionChips, and enriches Morning Briefing", async () => {
    const prevAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = TEST_SECRET;

    try {
      const { prisma } = createGoogleMockPrisma();
      const redis = createTestRedis();
      await saveGoogleClientCredentials(
        { clientId: "cid_mail", clientSecret: "sec_mail" },
        { prisma: prisma as never },
      );
      await exchangeGoogleCodeForTokens({
        code: "code_mail",
        redirectUri: "https://app.test/cb",
        prisma: prisma as never,
        redis,
        fetchImpl: async (url) =>
          String(url).includes("oauth2.googleapis.com/token")
            ? new Response(
                JSON.stringify({
                  access_token: "tok_mail",
                  refresh_token: "rt_mail",
                }),
                { status: 200 },
              )
            : new Response(JSON.stringify({ email: "divyesh@gmail.com" }), {
                status: 200,
              }),
      });

      const longBodyText =
        "URGENT: Token sk-secret1234567890abcdefghijklmnop leaked.\n" +
        "Line ".repeat(1200);
      const encodedBody = Buffer.from(longBodyText, "utf8").toString(
        "base64url",
      );
      let sendEndpointHit = false;

      const fetchImpl: typeof fetch = async (url, init) => {
        const u = String(url);
        if (u.includes("oauth2.googleapis.com/token")) {
          return new Response(
            JSON.stringify({ access_token: "tok_mail_refreshed" }),
            { status: 200 },
          );
        }
        if (u.includes("/messages/send")) {
          sendEndpointHit = true;
          return new Response("forbidden", { status: 403 });
        }
        if (u.includes("/messages?q=")) {
          return new Response(
            JSON.stringify({
              messages: [{ id: "m_1", threadId: "th_1" }],
            }),
            { status: 200 },
          );
        }
        if (u.includes("/messages/m_1?format=metadata")) {
          return new Response(
            JSON.stringify({
              id: "m_1",
              threadId: "th_1",
              labelIds: ["UNREAD"],
              snippet:
                "Please confirm interview slot today with sk-secret1234567890abcdef",
              payload: {
                headers: [
                  { name: "From", value: "Alice HR <alice@company.com>" },
                  { name: "Subject", value: "Urgent Interview Slot" },
                  { name: "Date", value: "Tue, 01 Dec 2026 07:30:00 +0530" },
                ],
              },
            }),
            { status: 200 },
          );
        }
        if (u.includes("/threads/th_1")) {
          return new Response(
            JSON.stringify({
              id: "th_1",
              messages: [
                {
                  id: "m_1",
                  payload: {
                    headers: [
                      { name: "From", value: "Alice HR <alice@company.com>" },
                      { name: "Subject", value: "Urgent Interview Slot" },
                    ],
                    mimeType: "text/plain",
                    body: { data: encodedBody },
                  },
                },
              ],
            }),
            { status: 200 },
          );
        }
        if (u.endsWith("/drafts") && (init?.method || "POST") === "POST") {
          return new Response(
            JSON.stringify({
              id: "dr_101",
              message: { id: "msg_draft_202", threadId: "th_1" },
            }),
            { status: 200 },
          );
        }
        if (u.includes("/events?")) {
          return new Response(
            JSON.stringify({
              items: [
                {
                  id: "ev_standup",
                  summary: "Platform Standup",
                  start: { dateTime: "2026-12-01T10:30:00+05:30" },
                  end: { dateTime: "2026-12-01T11:00:00+05:30" },
                },
              ],
            }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 200 });
      };

      const deps = { prisma: prisma as never, redis, fetchImpl };
      const emails = await searchEmails({ unreadOnly: true }, deps);
      assert.equal(emails.length, 1);
      assert.ok(!emails[0]!.snippet.includes("sk-secret1234567890"));

      const thread = await readEmailThread({ threadIdOrQuery: "th_1" }, deps);
      assert.ok(thread);
      assert.equal(thread.truncated, true);
      assert.ok(thread.body.length <= 4000);
      assert.ok(!thread.body.includes("sk-secret1234567890"));

      const actionItems = await extractEmailActionItems(
        { unreadOnly: true },
        deps,
      );
      assert.equal(actionItems[0]?.priority, "urgent");

      const draft = await createGmailDraft(
        {
          to: "alice@company.com",
          subject: "Re: Interview Slot",
          body: "2 PM IST works great.",
        },
        deps,
      );
      assert.equal(sendEndpointHit, false);
      assert.equal(draft.actionChip.kind, "gmail_open_draft");
      assert.ok(draft.draftUrl.includes("mail.google.com/mail"));

      // Tool orchestrator emits gmail_open_draft ActionChip into ctx.actionChips
      const oldFetch = globalThis.fetch;
      globalThis.fetch = fetchImpl;
      try {
        const ctx: ToolExecutionContext = {
          hasUserAnswer: true,
          channel: "web",
          prisma: prisma as never,
          createdProposals: [],
          pendingQuestion: null,
          mutatedDomains: new Set(),
          verifiedApprovalExecuted: false,
        };
        await dispatchTool(
          "createGmailDraft",
          JSON.stringify({
            to: "alice@company.com",
            subject: "Re: Slot",
            body: "Confirmed.",
          }),
          ctx,
        );
        assert.ok(ctx.actionChips?.some((c) => c.kind === "gmail_open_draft"));
      } finally {
        globalThis.fetch = oldFetch;
      }

      // Morning Briefing enrichment includes both Calendar event & unread email
      const oldBot = process.env.TELEGRAM_BOT_TOKEN;
      const oldChat = process.env.MY_TELEGRAM_CHAT_ID;
      process.env.TELEGRAM_BOT_TOKEN = "123:test-bot";
      process.env.MY_TELEGRAM_CHAT_ID = "777888";
      const sentTelegram: string[] = [];

      const briefingPrisma = {
        ...prisma,
        jarvisTask: {
          findMany: async () => [
            {
              id: "t_b1",
              title: "Prepare Deck",
              status: "pending",
              priority: "high",
              projectTag: "career",
              dueDate: null,
              completedAt: null,
              createdAt: new Date(),
              updatedAt: new Date(),
            },
          ],
        },
        habitDefinition: { findMany: async () => [] },
        habitLog: { findMany: async () => [] },
        scheduleWindow: {
          findMany: async () => [
            {
              id: "win_m",
              name: "Morning Command",
              weekdays: ["tue"],
              startTime: "08:00",
              endTime: "09:00",
              voiceBriefing: false,
              isActive: true,
              lastRunAt: null,
              lastRunStatus: null,
            },
          ],
          update: async () => ({}),
        },
        briefingDispatch: {
          findUnique: async () => null,
          create: async () => ({}),
        },
        reminder: { findMany: async () => [] },
        cronRunLog: { create: async () => ({}) },
        jarvisNotification: {
          findUnique: async () => null,
          create: async () => ({ id: "n1" }),
          update: async () => ({}),
        },
      };

      const dispatchRes = await executeCronDispatcher({
        now: new Date("2026-12-01T08:05:00+05:30"),
        prisma: briefingPrisma as never,
        skipProactiveNudges: true,
        skipReminders: true,
        fetchImpl: async (url, init) => {
          const u = String(url);
          if (u.includes("api.telegram.org")) {
            const payload = JSON.parse(String(init?.body ?? "{}")) as {
              text?: string;
            };
            sentTelegram.push(payload.text ?? "");
            return new Response(
              JSON.stringify({ ok: true, result: { message_id: 1 } }),
              {
                status: 200,
              },
            );
          }
          return fetchImpl(url, init);
        },
      });
      process.env.TELEGRAM_BOT_TOKEN = oldBot;
      process.env.MY_TELEGRAM_CHAT_ID = oldChat;

      assert.equal(dispatchRes.briefingsDispatched.length, 1);
      assert.ok(sentTelegram[0]!.includes("Platform Standup"));
      assert.ok(sentTelegram[0]!.includes("Urgent Interview Slot"));
    } finally {
      process.env.AUTH_SECRET = prevAuth;
    }
  });
});
