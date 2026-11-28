/**
 * @file jarvis-v7-m1.test.ts
 * @description Database-free unit tests for JARVIS v7 Milestone 1:
 *              Universal Outbound Formatter, zero-ID scrubber (CUID, UUID, prefixed IDs,
 *              tags, URL/date/rupee survival), Markdown-to-Telegram HTML conversion,
 *              plain-text fallback without raw asterisks, Telegram HTML templates,
 *              prompt zero-ID rule, and notification/voice/chat/telegram wiring.
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AIMessage } from "@langchain/core/messages";
import { applyOutboundReplyGuards } from "../src/server/jarvis/chat-service";
import {
  DEFAULT_JARVIS_PERSONA_PROMPT,
  ZERO_INTERNAL_ID_PROMPT_RULE,
} from "../src/server/jarvis/default-persona";
import {
  escapeTelegramHtml,
  formatOutboundMessage,
  stripInternalIds,
  stripTelegramHtmlToPlainText,
} from "../src/server/jarvis/formatters/outbound-formatter";
import {
  buildCareerShortlistCard,
  buildMorningBriefingCard,
  buildPendingProposalCard,
  buildReminderNudgeCard,
  buildRunnerAlertCard,
  buildScheduleWindowCard,
} from "../src/server/jarvis/formatters/telegram-templates";
import { runResearchAgentNode } from "../src/server/jarvis/graph/agents/research-agent";
import { JarvisGraphState } from "../src/server/jarvis/graph/state";
import { notifyJobScoutShortlist } from "../src/server/jarvis/jobs/job-scout";
import { synthesizeAgentResults } from "../src/server/jarvis/graph/synthesizer";
import { upsertNotification } from "../src/server/jarvis/notification-repository";
import {
  sendTelegramMessage,
  sendTelegramVoice,
} from "../src/server/jarvis/telegram-service";
import { sanitizeForSpeech } from "../src/server/jarvis/voice-service";

describe("JARVIS v7 M1 — Zero-ID Scrubber & Outbound Formatter", () => {
  it("strips CUIDs, UUIDv4s, prefixed IDs, and (ID: ...) tags while collapsing leftover artifacts", () => {
    const cuid = "clx9a2bcd123456789012345a";
    const cuid2 = "cmi4k9m2a1b2c3d4e5f6g7h8i";
    const uuid = "550e8400-e29b-41d4-a716-446655440000";

    const dirty = [
      `Completed **Ship v7** (ID: ${cuid})`,
      `Goal updated [id: ${uuid}] — \`${cuid}\` #cmi4a8f12`,
      `Proposal: (${cuid2})`,
      `Prefixed: task_abc123def456 goal_9876543210 proj_1122334455 prop_aabbccddeeff mem_1122334455 rem_1122334455 win_1122334455 job_1122334455`,
      `Bare UUID ${uuid} removed cleanly.`,
    ].join("\n");

    const cleaned = stripInternalIds(dirty);

    assert.equal(cleaned.includes(cuid), false);
    assert.equal(cleaned.includes(cuid2), false);
    assert.equal(cleaned.includes(uuid), false);
    assert.equal(cleaned.includes("#cmi4a8f12"), false);
    assert.equal(cleaned.includes("task_abc123def456"), false);
    assert.equal(cleaned.includes("goal_9876543210"), false);
    assert.equal(cleaned.includes("proj_1122334455"), false);
    assert.equal(cleaned.includes("prop_aabbccddeeff"), false);
    assert.equal(cleaned.includes("mem_1122334455"), false);
    assert.equal(cleaned.includes("rem_1122334455"), false);
    assert.equal(cleaned.includes("win_1122334455"), false);
    assert.equal(cleaned.includes("job_1122334455"), false);
    assert.equal(cleaned.includes("()"), false);
    assert.equal(cleaned.includes("[]"), false);
    assert.equal(cleaned.includes("  "), false);
    assert.ok(cleaned.includes("Completed **Ship v7**"));
    assert.ok(cleaned.includes("Goal updated"));
    assert.ok(!cleaned.includes("Proposal:"));
    assert.ok(cleaned.includes("Bare UUID removed cleanly."));
  });

  it("preserves URLs (even containing UUIDs/IDs), ISO dates, rupee amounts, and fenced code blocks", () => {
    const input = [
      "Paid ₹50,000 on 2026-11-28 (ID: clx9a2bcd123456789012345a).",
      "Apply at https://jobs.ashbyhq.com/linear/550e8400-e29b-41d4-a716-446655440000?ref=task_123456789012",
      "```ts",
      'const sampleId = "task_123456789012";',
      "```",
    ].join("\n");

    const scrubbed = stripInternalIds(input);

    assert.ok(scrubbed.includes("₹50,000"));
    assert.ok(scrubbed.includes("2026-11-28"));
    assert.ok(
      scrubbed.includes(
        "https://jobs.ashbyhq.com/linear/550e8400-e29b-41d4-a716-446655440000?ref=task_123456789012",
      ),
    );
    assert.ok(scrubbed.includes('const sampleId = "task_123456789012";'));
    assert.equal(scrubbed.includes("clx9a2bcd123456789012345a"), false);
  });

  it("converts Markdown cleanly to escaped Telegram HTML while keeping snake_case literal", () => {
    const markdown = [
      "## Daily Summary",
      "---",
      "- Build `next_js` & next_js_app with _high priority_ (ID: clx9a2bcd123456789012345a)",
      "- Budget check: Spend < ₹50,000 & Debt > ₹10,000",
      "- [Read Docs](https://nextjs.org/docs_v1?a=1&b=2)",
      "",
      "| Metric | Value |",
      "| --- | --- |",
      "| Savings | ₹30,000 |",
      "| Habits | 2/2 |",
    ].join("\n");

    const html = formatOutboundMessage(markdown, "telegram");

    assert.ok(html.includes("<b>Daily Summary</b>"));
    assert.equal(html.includes("##"), false);
    assert.equal(html.includes("---"), false);
    assert.equal(html.includes("| --- |"), false);
    assert.equal(html.includes("**"), false);
    assert.ok(html.includes("<code>next_js</code>"));
    assert.ok(html.includes("next_js_app"));
    assert.ok(html.includes("<i>high priority</i>"));
    assert.ok(html.includes("&lt; ₹50,000 &amp; Debt &gt; ₹10,000"));
    assert.ok(
      html.includes(
        '<a href="https://nextjs.org/docs_v1?a=1&amp;b=2">Read Docs</a>',
      ),
    );
    assert.ok(html.includes("• <b>Savings:</b> ₹30,000"));
    assert.ok(html.includes("• <b>Habits:</b> 2/2"));
    assert.equal(html.includes("clx9a2bcd123456789012345a"), false);
  });

  it("converts Telegram HTML to clean plain text fallback with zero raw asterisks or tags", () => {
    const html =
      '<b>MORNING BRIEFING</b>\n• <code>next_js</code> &amp; <a href="https://example.com?a=1&amp;b=2">Open App</a>\nUnclosed **bold';
    const plain = stripTelegramHtmlToPlainText(html);

    assert.equal(plain.includes("<b>"), false);
    assert.equal(plain.includes("<code>"), false);
    assert.equal(plain.includes("<a "), false);
    assert.equal(plain.includes("**"), false);
    assert.ok(plain.includes("MORNING BRIEFING"));
    assert.ok(
      plain.includes("next_js & Open App (https://example.com?a=1&b=2)"),
    );
  });

  it("sends parse_mode: HTML in sendTelegramMessage, keeps callback_data intact, and falls back to plain text on parse error", async () => {
    const origBot = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = "123456:test-token";

    const calls: Array<{
      text: string;
      parse_mode?: string;
      reply_markup?: unknown;
    }> = [];

    const mockFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = JSON.parse(String(init?.body ?? "{}")) as {
        text: string;
        parse_mode?: string;
        reply_markup?: unknown;
      };
      calls.push(body);

      if (calls.length === 1) {
        return new Response(
          JSON.stringify({
            ok: false,
            description: "Bad Request: can't parse entities",
          }),
          { status: 400 },
        );
      }
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 99 } }),
        { status: 200 },
      );
    }) as typeof fetch;

    const mockProviderPrisma = {
      providerSecret: {
        findUnique: async () => null,
        findMany: async () => [],
      },
    };

    try {
      const replyMarkup = {
        inline_keyboard: [
          [
            {
              text: "Approve",
              callback_data: "prop:approve:clx9a2bcd123456789012345a",
            },
          ],
        ],
      };

      const res = await sendTelegramMessage(
        "777888999",
        "**Expense** (ID: clx9a2bcd123456789012345a) `next_js` ₹500",
        mockProviderPrisma as never,
        {
          replyMarkup,
          fetchImpl: mockFetch,
        },
      );

      assert.equal(res.ok, true);
      assert.equal(calls.length, 2);

      // First call uses HTML parse_mode and scrubbed text while preserving callback_data
      assert.equal(calls[0]!.parse_mode, "HTML");
      assert.ok(calls[0]!.text.includes("<b>Expense</b>"));
      assert.ok(calls[0]!.text.includes("<code>next_js</code>"));
      assert.equal(calls[0]!.text.includes("clx9a2bcd123456789012345a"), false);
      assert.deepEqual(calls[0]!.reply_markup, replyMarkup);

      // Second call falls back to plain text with no parse_mode, no tags, no **
      assert.equal(calls[1]!.parse_mode, undefined);
      assert.equal(calls[1]!.text.includes("<b>"), false);
      assert.equal(calls[1]!.text.includes("**"), false);
      assert.ok(calls[1]!.text.includes("Expense next_js ₹500"));
      assert.deepEqual(calls[1]!.reply_markup, replyMarkup);
    } finally {
      if (origBot !== undefined) process.env.TELEGRAM_BOT_TOKEN = origBot;
      else delete process.env.TELEGRAM_BOT_TOKEN;
    }
  });

  it("wires zero-ID scrubbing through web chat guards, speech sanitizer, notifications, templates, and prompts", async () => {
    const cuid = "clx9a2bcd123456789012345a";

    // Web chat guard
    const webReply = applyOutboundReplyGuards(
      `Done! Updated **Goal** (ID: ${cuid}) on 2026-11-28.`,
      { verifiedApprovalExecuted: false, executedTools: [] },
    );
    assert.equal(webReply.includes(cuid), false);
    assert.ok(webReply.includes("Updated **Goal**"));
    assert.ok(webReply.includes("2026-11-28"));

    // Speech sanitizer
    const spoken = sanitizeForSpeech(
      `**Good morning Divyesh!** Task (ID: ${cuid}) — <b>Ready</b>.`,
      200,
    );
    assert.equal(spoken.includes(cuid), false);
    assert.equal(spoken.includes("<b>"), false);
    assert.ok(spoken.includes("Good morning Divyesh!"));

    // Notification repository preserves sourceId & dedupeKey while scrubbing title & body
    let inserted: Record<string, unknown> | null = null;
    const notifClient = {
      jarvisNotification: {
        findUnique: async () => null,
        findMany: async () => [],
        create: async ({ data }: { data: Record<string, unknown> }) => {
          inserted = data;
          return {
            id: "notif_1",
            ...data,
            webReadAt: null,
            webDismissedAt: null,
            telegramSentAt: null,
            telegramError: null,
            createdAt: new Date(),
            updatedAt: new Date(),
          };
        },
        update: async () => {
          throw new Error("unused");
        },
        updateMany: async () => ({ count: 0 }),
      },
    };

    const longTitle = `**Urgent Alert** (ID: ${cuid}) Complete architecture review for second brain life OS immediately`;
    await upsertNotification(
      {
        dedupeKey: `task_due:${cuid}:2026-11-28`,
        kind: "task_due",
        title: longTitle,
        body: `Task (${cuid}) is **due** [now](https://example.com)\nLine 2\nLine 3`,
        sourceId: cuid,
      },
      notifClient as never,
    );

    assert.ok(inserted);
    assert.equal(
      (inserted as { dedupeKey: string }).dedupeKey,
      `task_due:${cuid}:2026-11-28`,
    );
    assert.equal((inserted as { sourceId: string }).sourceId, cuid);
    const savedTitle = (inserted as { title: string }).title;
    const savedBody = (inserted as { body: string }).body;
    assert.ok(savedTitle.length <= 60);
    assert.equal(savedTitle.includes(cuid), false);
    assert.equal(savedTitle.includes("**"), false);
    assert.equal(savedBody.includes(cuid), false);
    assert.equal(savedBody.includes("**"), false);
    assert.equal(savedBody.split("\n").length <= 2, true);

    // Templates HTML-escape interpolated text & scrub IDs
    const briefing = buildMorningBriefingCard({
      dateLabel: "Sat, 28 Nov · IST",
      priorities: [{ title: `Ship A < B & C (${cuid})`, area: "Career" }],
      habits: ["Gym", "Reading"],
      habitsLoggedCount: 1,
      habitsTotalCount: 2,
      nextAction: "Knock out Priority 1",
    });
    assert.ok(briefing.includes("<b>MORNING COMMAND BRIEFING</b>"));
    assert.ok(briefing.includes("Ship A &lt; B &amp; C"));
    assert.equal(briefing.includes(cuid), false);

    const scheduleCard = buildScheduleWindowCard({
      name: "Evening Block",
      daysLabel: "Tuesday",
      timeLabel: "19:15 – 20:45 IST",
    });
    assert.ok(scheduleCard.includes("19:15 – 20:45 IST"));

    const proposalCard = buildPendingProposalCard({
      kind: "log_expense",
      summary: `₹350 · Food & Diet (ID: ${cuid})`,
      impactPreview: "Monthly spend rises to ₹1,350",
    });
    assert.ok(proposalCard.includes("<b>EXPENSE PROPOSAL</b>"));
    assert.ok(proposalCard.includes("₹350 · Food &amp; Diet"));
    assert.equal(proposalCard.includes(cuid), false);

    const nudgeCard = buildReminderNudgeCard({
      kind: "reminder",
      title: "JARVIS REMINDER",
      body: `Review PR (${cuid})`,
      dueTimeIst: "28 Nov, 08:00 PM IST",
    });
    assert.ok(nudgeCard.includes("<b>JARVIS REMINDER</b>"));
    assert.equal(nudgeCard.includes(cuid), false);

    const jobCard = buildCareerShortlistCard({
      company: "Linear & Co",
      role: "Staff AI Engineer",
      matchScore: 92,
      atsPlatform: "ashby",
      location: "Remote",
      sourceUrl: "https://jobs.ashbyhq.com/linear/staff?x=1&y=2",
    });
    assert.ok(jobCard.includes("Linear &amp; Co"));
    assert.ok(
      jobCard.includes(
        '<a href="https://jobs.ashbyhq.com/linear/staff?x=1&amp;y=2">View Career Page</a>',
      ),
    );

    const runnerCard = buildRunnerAlertCard({
      status: "applied_auto",
      role: "AI Engineer",
      company: "Acme <AI>",
      confirmationId: "CONF-42",
    });
    assert.ok(runnerCard.includes("Acme &lt;AI&gt;"));
    assert.ok(runnerCard.includes("<code>CONF-42</code>"));

    // Escape helper check
    assert.equal(
      escapeTelegramHtml("A & B < C > D"),
      "A &amp; B &lt; C &gt; D",
    );

    // Prompt zero-ID rule check (default persona + shared specialist prompt)
    assert.ok(
      DEFAULT_JARVIS_PERSONA_PROMPT.includes(ZERO_INTERNAL_ID_PROMPT_RULE),
    );

    let capturedSystemPrompt = "";
    const state = JarvisGraphState.spec.userInput
      ? {
          userInput: "Check docs",
          channel: "web" as const,
          recentSummary: "",
          preRoutedEntry: "planner" as const,
          tasks: [],
          activeTask: {
            id: "t_1",
            agent: "ResearchAgent" as const,
            label: "Research",
            instruction: "Check docs",
            thinkingLevel: "low" as const,
            needsRag: false,
          },
          agentResults: [],
          executedTools: [],
          createdProposals: [],
          mutatedDomains: [],
          verifiedApprovalExecuted: false,
          pendingQuestion: null,
          ragInfo: null,
          synthesizerMeta: null,
          finalResponse: "",
        }
      : (null as never);

    await runResearchAgentNode(state, {
      configurable: {
        ctx: {
          definedHabitNames: [],
          maxParallelAgents: 1,
          ragTopK: 4,
          createModelFn: async () => ({
            model: {
              invoke: async (messages: Array<{ content: unknown }>) => {
                capturedSystemPrompt = String(messages[0]?.content ?? "");
                return new AIMessage({ content: "Done." });
              },
            } as never,
            candidates: [],
            primaryCandidate: {
              provider: "gemini",
              model: "test-model",
              baseURL: "",
            },
          }),
        },
      },
    });
    assert.ok(capturedSystemPrompt.includes(ZERO_INTERNAL_ID_PROMPT_RULE));

    // Job scout shortlist sends HTML card and keeps job:approve:<id> intact
    const scoutSent: Array<{ text: string; callbacks: string[] }> = [];
    await notifyJobScoutShortlist(
      [
        {
          id: "job_123456789012",
          company: "Linear",
          role: "AI Engineer",
          matchScore: 90,
          atsPlatform: "ashby",
          sourceUrl: "https://jobs.ashbyhq.com/linear/ai",
        },
      ],
      async (text, markup) => {
        scoutSent.push({
          text,
          callbacks:
            markup?.inline_keyboard.flat().map((b) => b.callback_data) ?? [],
        });
      },
    );
    assert.equal(scoutSent.length, 1);
    assert.ok(
      scoutSent[0]!.text.includes("<b>CAREER SHORTLIST · 90% MATCH</b>"),
    );
    assert.ok(scoutSent[0]!.callbacks.includes("job:approve:job_123456789012"));
  });

  it("strips markdown and internal IDs from Telegram voice captions before the 1024-char limit", async () => {
    const origBot = process.env.TELEGRAM_BOT_TOKEN;
    process.env.TELEGRAM_BOT_TOKEN = "123456:test-token";

    let capturedCaption = "";
    const mockFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const form = init?.body as FormData;
      capturedCaption = String(form.get("caption") ?? "");
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 101 } }),
        { status: 200 },
      );
    }) as typeof fetch;

    const mockProviderPrisma = {
      providerSecret: {
        findUnique: async () => null,
        findMany: async () => [],
      },
    };

    try {
      const cuid = "clx9a2bcd123456789012345a";
      await sendTelegramVoice(
        "777888999",
        Buffer.from("fake-mp3"),
        `**Morning Briefing** _ready_ (ID: ${cuid}) — ` + "x".repeat(1100),
        mockProviderPrisma as never,
        { fetchImpl: mockFetch },
      );

      assert.equal(capturedCaption.includes("**"), false);
      assert.equal(capturedCaption.includes("_ready_"), false);
      assert.equal(capturedCaption.includes(cuid), false);
      assert.ok(capturedCaption.includes("Morning Briefing ready"));
      assert.ok(capturedCaption.length <= 1024);
    } finally {
      if (origBot !== undefined) process.env.TELEGRAM_BOT_TOKEN = origBot;
      else delete process.env.TELEGRAM_BOT_TOKEN;
    }
  });

  it("includes ZERO_INTERNAL_ID_PROMPT_RULE in synthesizer system prompt", async () => {
    let capturedPrompt = "";

    const result = await synthesizeAgentResults(
      "Summarize my tasks and finances",
      [
        {
          taskId: "t1",
          agent: "OpsAgent",
          provider: "gemini",
          model: "test-model",
          latencyMs: 12,
          inputTokens: 10,
          outputTokens: 8,
          ok: true,
          summary: "Listed tasks",
          reply: "Tasks checked.",
        },
        {
          taskId: "t2",
          agent: "FinanceAgent",
          provider: "gemini",
          model: "test-model",
          latencyMs: 15,
          inputTokens: 12,
          outputTokens: 9,
          ok: true,
          summary: "Checked ledger",
          reply: "Spent ₹500 today.",
        },
      ],
      {
        definedHabitNames: [],
        maxParallelAgents: 2,
        ragTopK: 4,
        createModelFn: async () => ({
          model: {
            stream: async (messages: Array<{ content: unknown }>) => {
              capturedPrompt = String(messages[0]?.content ?? "");
              return (async function* () {
                yield { content: "All set." };
              })();
            },
          } as never,
          candidates: [],
          primaryCandidate: {
            provider: "gemini",
            model: "test-model",
            baseURL: "",
          },
        }),
      },
    );

    assert.equal(result.finalResponse, "All set.");
    assert.ok(capturedPrompt.includes(ZERO_INTERNAL_ID_PROMPT_RULE));
  });
});
