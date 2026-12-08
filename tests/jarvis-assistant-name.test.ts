/**
 * @file jarvis-assistant-name.test.ts
 * @description Unit and integration tests for custom AI assistant display name (`assistantName`):
 *              sanitization/bounds validation, Prisma + Redis hot cache (`jarvis:hot:settings:v1`),
 *              Onboarding Step 2 Q1 immediate persistence, prompt/dossier interpolation,
 *              and Telegram/Smart Template branding.
 *
 * @author Divyesh
 * @created 2026-12-08
 */

import assert from "node:assert/strict";
import { afterEach, describe, it } from "node:test";
import { AIMessage } from "@langchain/core/messages";
import { processOnboardingInterviewRequest } from "@/app/api/admin/onboarding/interview/route";
import {
  ASSISTANT_NAME_MAX_LENGTH,
  ASSISTANT_NAME_PRESETS,
  DEFAULT_ASSISTANT_NAME,
  formatAssistantIdentityDirective,
  interpolateAssistantName,
  resolveAssistantName,
  sanitizeAssistantName,
  stripAssistantNameControlAndHtml,
  stripAssistantNameUnsafeChars,
  validateAssistantNameInput,
} from "@/lib/assistant-name";
import type { AdminSessionPayload } from "@/server/auth/session";
import { buildDefaultPersonaPrompt } from "@/server/jarvis/default-persona";
import { renderSmartTemplate } from "@/server/jarvis/formatters/smart-template-engine";
import {
  buildMorningBriefingCard,
  buildPendingProposalCard,
  buildReminderNudgeCard,
  buildScheduleWindowCard,
} from "@/server/jarvis/formatters/telegram-templates";
import { runOpsAgentNode } from "@/server/jarvis/graph/agents/ops-agent";
import { runVoiceAgentNode } from "@/server/jarvis/graph/agents/voice-agent";
import { synthesizeAgentResults } from "@/server/jarvis/graph/synthesizer";
import {
  JARVIS_HOT_SETTINGS_KEY,
  loadJarvisTurnHotContext,
  type HotCacheRedisClient,
} from "@/server/jarvis/hot-cache";
import {
  buildDeterministicOnboardingDraft,
  CORE_QUESTIONS,
} from "@/server/jarvis/onboarding/onboarding-service";
import { extractPreferredAddressFromText } from "@/server/jarvis/rag/rule-detector";
import {
  buildFallbackMasterDossier,
  compileSftAndDpoDatasets,
  type TrainingSourcesPayload,
} from "@/server/jarvis/rag/training-compiler";
import { buildCommuteInterviewSystemPrompt } from "@/server/jarvis/voice/interview-service";
import {
  clearJarvisSettingsCache,
  DEFAULT_JARVIS_SETTINGS,
  updateAssistantName,
} from "@/server/jarvis/voice-settings-repository";

function createFakeRedis(): HotCacheRedisClient & {
  store: Map<string, string>;
  deleted: string[];
  mgetCalls: string[][];
} {
  const store = new Map<string, string>();
  const deleted: string[] = [];
  const mgetCalls: string[][] = [];
  return {
    store,
    deleted,
    mgetCalls,
    async mget<TData extends unknown[] = unknown[]>(
      ...keys: string[]
    ): Promise<TData> {
      mgetCalls.push(keys);
      return keys.map((k) => {
        const raw = store.get(k);
        if (raw === undefined) return null;
        try {
          return JSON.parse(raw);
        } catch {
          return raw;
        }
      }) as TData;
    },
    async set(key: string, value: unknown): Promise<unknown> {
      store.set(key, typeof value === "string" ? value : JSON.stringify(value));
      return "OK";
    },
    async del(...keys: string[]): Promise<number> {
      deleted.push(...keys);
      let removed = 0;
      for (const k of keys) {
        if (store.delete(k)) removed++;
      }
      return removed;
    },
  };
}

describe("Custom Assistant Display Name (assistantName)", () => {
  afterEach(() => {
    clearJarvisSettingsCache();
  });

  it("validates, strips control chars & HTML, and enforces 1-24 char boundaries", () => {
    assert.deepEqual(
      [...ASSISTANT_NAME_PRESETS],
      ["JARVIS", "FRIDAY", "ATLAS", "NOVA"],
    );

    assert.equal(
      stripAssistantNameControlAndHtml("\u0000<b>Atlas</b>\n "),
      "Atlas ",
    );
    assert.equal(
      stripAssistantNameUnsafeChars(
        "\u0007  <script>alert(1)</script>  Nova  ",
      ),
      "alert(1) Nova",
    );
    assert.equal(sanitizeAssistantName("<b>Aegis</b>\u0001"), "Aegis");

    assert.deepEqual(validateAssistantNameInput("FRIDAY"), {
      ok: true,
      value: "FRIDAY",
    });
    assert.deepEqual(validateAssistantNameInput("X"), { ok: true, value: "X" });

    const exactly24 = "A".repeat(ASSISTANT_NAME_MAX_LENGTH);
    assert.deepEqual(validateAssistantNameInput(exactly24), {
      ok: true,
      value: exactly24,
    });

    const tooLong = "B".repeat(ASSISTANT_NAME_MAX_LENGTH + 1);
    assert.equal(validateAssistantNameInput(tooLong).ok, false);
    assert.equal(validateAssistantNameInput("").ok, false);
    assert.equal(validateAssistantNameInput("   \u0000<b></b>   ").ok, false);

    assert.equal(resolveAssistantName(undefined), DEFAULT_ASSISTANT_NAME);
    assert.equal(
      resolveAssistantName({ settings: { assistantName: "NOVA" } }),
      "NOVA",
    );
    assert.equal(
      interpolateAssistantName(
        "Hello from {{ASSISTANT_NAME}} ({{ASSISTANT_NAME}}).",
        "ATLAS",
      ),
      "Hello from ATLAS (ATLAS).",
    );
    assert.equal(
      formatAssistantIdentityDirective("FRIDAY"),
      "Your display name is FRIDAY. Always refer to yourself as FRIDAY when asked your name.",
    );
  });

  it("hydrates assistantName in single Redis MGET and invalidates jarvis:hot:settings:v1 on update", async () => {
    const fakeRedis = createFakeRedis();
    let storedSettings = {
      ...DEFAULT_JARVIS_SETTINGS,
      assistantName: "ATLAS",
    };

    const settingsStore = {
      async findUnique() {
        return storedSettings;
      },
      async findFirst() {
        return storedSettings;
      },
      async upsert({
        update,
      }: {
        where: { id: string };
        create: Record<string, unknown>;
        update: Record<string, unknown>;
      }) {
        storedSettings = {
          ...storedSettings,
          ...(update as Partial<typeof storedSettings>),
        };
        return storedSettings;
      },
    };

    const prismaStub = { jarvisSettings: settingsStore };

    // First load backfills JARVIS_HOT_SETTINGS_KEY via single MGET
    const missCtx = await loadJarvisTurnHotContext({
      redis: fakeRedis,
      loadPersona: async () => ({
        id: "p1",
        version: 1,
        systemPrompt: "You are {{ASSISTANT_NAME}}.",
        changeSummary: "init",
        isActive: true,
        createdAt: new Date(),
      }),
      loadProfile: async () => ({
        goals: [],
        habits: [],
        scheduleWindows: [],
        isEmpty: true,
        missingSlots: [],
        debtPaidPaise: 0,
        debtRemainingPaise: null,
        debtPrincipalPaise: null,
        percentPaid: null,
        loanConfigured: false,
      }),
      loadKeys: async () => ({
        groq: null,
        gemini: null,
        mistral: null,
        openrouter: null,
        murf: null,
        firecrawl: null,
      }),
      loadSettings: async () => storedSettings,
      loadRules: async () => [],
    });

    assert.equal(fakeRedis.mgetCalls.length, 1);
    assert.ok(fakeRedis.mgetCalls[0]?.includes(JARVIS_HOT_SETTINGS_KEY));
    assert.equal(missCtx.settings.assistantName, "ATLAS");
    assert.ok(fakeRedis.store.has(JARVIS_HOT_SETTINGS_KEY));

    // Second load hits single Redis MGET without calling DB loader
    let settingsLoaderCalled = false;
    const hitCtx = await loadJarvisTurnHotContext({
      redis: fakeRedis,
      loadPersona: async () => missCtx.persona,
      loadProfile: async () => missCtx.compactProfile,
      loadKeys: async () => missCtx.providerKeys,
      loadSettings: async () => {
        settingsLoaderCalled = true;
        return storedSettings;
      },
      loadRules: async () => [],
    });

    assert.equal(settingsLoaderCalled, false);
    assert.equal(hitCtx.cacheStatus, "hit");
    assert.equal(hitCtx.settings.assistantName, "ATLAS");

    // Repository validation rejects oversized input before touching DB
    await assert.rejects(
      () => updateAssistantName("X".repeat(25), prismaStub),
      /24 characters/,
    );

    // Valid update persists clean name and invalidates cache
    const updated = await updateAssistantName("<b>  NOVA </b>", prismaStub);
    assert.equal(updated.assistantName, "NOVA");
  });

  it("asks Question 1 for assistantName and persists immediately via onboarding interview endpoint", async () => {
    assert.equal(
      CORE_QUESTIONS[0]?.question,
      "What name would you like to give me?",
    );
    assert.deepEqual(
      [...(CORE_QUESTIONS[0]?.chips ?? [])],
      ["JARVIS", "FRIDAY", "ATLAS", "NOVA"],
    );

    const settingsByKey = new Map<string, Record<string, unknown>>();
    const users = new Map<string, Record<string, unknown>>();
    users.set("user_1", {
      id: "user_1",
      email: "divyesh@example.com",
      name: "Divyesh",
      role: "owner",
      status: "active",
      onboardingStep: 2,
      onboardingCompletedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });

    const prismaMock = {
      user: {
        async findUnique({
          where,
        }: {
          where: { id?: string; email?: string };
        }) {
          if (where.id) return users.get(where.id) ?? null;
          if (where.email === "divyesh@example.com")
            return users.get("user_1")!;
          return null;
        },
        async upsert({ create }: { create: Record<string, unknown> }) {
          return { ...create, id: "user_1" };
        },
        async update({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) {
          const u = users.get(where.id) ?? {};
          Object.assign(u, data);
          return u;
        },
      },
      jarvisSettings: {
        async upsert({
          where,
          create,
          update,
        }: {
          where: { id?: string; userId?: string };
          create: Record<string, unknown>;
          update: Record<string, unknown>;
        }) {
          const key = where.id ?? where.userId ?? "default";
          const existing = settingsByKey.get(key) ?? { ...create };
          const next = { ...existing, ...update };
          settingsByKey.set(key, next);
          return next;
        },
      },
    };

    const session: AdminSessionPayload = {
      sub: "user_1",
      userId: "user_1",
      email: "divyesh@example.com",
      name: "Divyesh",
      role: "owner",
      status: "active",
      onboardingComplete: false,
    };

    let invalidated = false;
    const okRes = await processOnboardingInterviewRequest(
      session,
      {
        turnIndex: 1,
        history: [
          {
            question: "What name would you like to give me?",
            answer: "<script>  </script>FRIDAY\u0000",
          },
        ],
      },
      {
        prisma: prismaMock as never,
        invalidateHotCacheFn: async () => {
          invalidated = true;
        },
      },
    );

    assert.equal(okRes.status, 200);
    const okJson = (await okRes.json()) as {
      assistantName: string;
      profileDraft: { assistantName: string; personaRules: string[] };
    };
    assert.equal(okJson.assistantName, "FRIDAY");
    assert.equal(okJson.profileDraft.assistantName, "FRIDAY");
    assert.equal(okJson.profileDraft.personaRules.length, 0);
    assert.equal(settingsByKey.get("default")?.assistantName, "FRIDAY");
    assert.equal(invalidated, true);

    const badRes = await processOnboardingInterviewRequest(
      session,
      {
        turnIndex: 1,
        history: [
          {
            question: "What name would you like to give me?",
            answer: "TooLongAssistantNameBeyond24Chars",
          },
        ],
      },
      { prisma: prismaMock as never, skipHotCache: true },
    );
    assert.equal(badRes.status, 400);

    const emptyHtmlRes = await processOnboardingInterviewRequest(
      session,
      {
        turnIndex: 1,
        history: [
          {
            question: "What name would you like to give me?",
            answer: "<b>   </b>",
          },
        ],
      },
      { prisma: prismaMock as never, skipHotCache: true },
    );
    assert.equal(emptyHtmlRes.status, 400);

    const draft = buildDeterministicOnboardingDraft(
      [
        {
          question: "What name would you like to give me?",
          answer: "NOVA",
        },
        {
          question: "What should I call you, and how should I deliver answers?",
          answer: "Call me Boss, ultra-concise bullets",
        },
      ],
      "Divyesh",
    );
    assert.equal(draft.assistantName, "NOVA");
    assert.equal(draft.preferredAddress, "Boss");
    assert.ok(draft.personaRules.some((r) => r.includes("Delivery style:")));
  });

  it("interpolates {{ASSISTANT_NAME}} and prepends identity directive across prompts, synthesizer, voice interview, and training dossier", async () => {
    const defaultPrompt = buildDefaultPersonaPrompt("Boss", "NOVA");
    assert.ok(
      defaultPrompt.startsWith(
        "Your display name is NOVA. Always refer to yourself as NOVA when asked your name.",
      ),
    );
    assert.ok(defaultPrompt.includes("You are NOVA,"));
    assert.equal(defaultPrompt.includes("{{ASSISTANT_NAME}}"), false);

    let capturedOpsPrompt = "";
    let capturedVoicePrompt = "";
    let capturedSynthPrompt = "";

    const makeRuntime = (sink: (prompt: string) => void) => ({
      prisma: undefined,
      definedHabitNames: [],
      hotContext: {
        persona: {
          id: "p1",
          version: 1,
          systemPrompt:
            "Your display name is {{ASSISTANT_NAME}}. Always refer to yourself as {{ASSISTANT_NAME}} when asked your name.\nYou are {{ASSISTANT_NAME}}, concise OS.",
          changeSummary: "v1",
          isActive: true,
          createdAt: new Date(),
        },
        profileSnapshot: {
          goals: [],
          habits: [],
          scheduleWindows: [],
          isEmpty: true,
          missingSlots: [],
        },
        compactProfile: {
          goals: [],
          habits: [],
          scheduleWindows: [],
          isEmpty: true,
          missingSlots: [],
          debtPaidPaise: 0,
          debtRemainingPaise: null,
          debtPrincipalPaise: null,
          percentPaid: null,
          loanConfigured: false,
        },
        providerKeys: {
          groq: null,
          gemini: null,
          mistral: null,
          openrouter: null,
          murf: null,
          firecrawl: null,
        },
        settings: {
          ...DEFAULT_JARVIS_SETTINGS,
          assistantName: "FRIDAY",
          preferredAddress: "Boss",
        },
        personaRules: [],
        cacheStatus: "hit" as const,
      },
      createModelFn: async () => ({
        primaryCandidate: {
          provider: "gemini" as const,
          model: "gemini-4-hydrogen",
          baseURL: "",
          thinkingLevel: "low" as const,
        },
        candidates: [],
        model: {
          invoke: async (msgs: Array<{ content?: unknown }>) => {
            sink(String(msgs[0]?.content ?? ""));
            return new AIMessage("Ready, Boss.") as never;
          },
          async *stream(msgs: Array<{ content?: unknown }>) {
            sink(String(msgs[0]?.content ?? ""));
            yield { content: "Ready, Boss." };
          },
        } as never,
      }),
    });

    const baseState = {
      userInput: "Check status",
      channel: "web" as const,
      recentSummary: "",
      preRoutedEntry: "pre_router_ops" as const,
      tasks: [],
      agentResults: [],
      executedTools: [],
      createdProposals: [],
      mutatedDomains: [],
      verifiedApprovalExecuted: false,
      pendingQuestion: null,
      ragInfo: null,
      synthesizerMeta: null,
      finalResponse: "",
    };

    await runOpsAgentNode(
      {
        ...baseState,
        activeTask: {
          id: "t1",
          agent: "OpsAgent",
          label: "Ops",
          instruction: "Check tasks",
          thinkingLevel: "low",
          needsRag: false,
        },
      },
      {
        configurable: {
          ctx: makeRuntime((p) => {
            capturedOpsPrompt = p;
          }),
        },
      },
    );

    assert.equal(capturedOpsPrompt.indexOf("[USER SALUTATION]"), 0);
    assert.ok(
      capturedOpsPrompt.includes(
        "[ASSISTANT IDENTITY]\nYour display name is FRIDAY. Always refer to yourself as FRIDAY when asked your name.",
      ),
    );
    assert.ok(capturedOpsPrompt.includes("You are FRIDAY OpsAgent"));
    assert.equal(capturedOpsPrompt.includes("{{ASSISTANT_NAME}}"), false);

    await runVoiceAgentNode(
      {
        ...baseState,
        channel: "voice",
        preRoutedEntry: "pre_router_voice",
        activeTask: {
          id: "t2",
          agent: "VoiceAgent",
          label: "Voice",
          instruction: "Say hello",
          thinkingLevel: "low",
          needsRag: false,
        },
      },
      {
        configurable: {
          ctx: makeRuntime((p) => {
            capturedVoicePrompt = p;
          }),
        },
      },
    );

    assert.equal(capturedVoicePrompt.indexOf("[USER SALUTATION]"), 0);
    assert.ok(capturedVoicePrompt.includes("You are FRIDAY speaking aloud"));
    assert.equal(capturedVoicePrompt.includes("{{ASSISTANT_NAME}}"), false);

    await synthesizeAgentResults(
      "Give me my status",
      [
        {
          taskId: "t1",
          agent: "OpsAgent",
          ok: true,
          summary: "1 task open.",
          reply: "1 task open.",
          provider: "gemini",
          model: "gemini-4-hydrogen",
          latencyMs: 120,
          inputTokens: 10,
          outputTokens: 10,
        },
        {
          taskId: "t2",
          agent: "FinanceAgent",
          ok: true,
          summary: "₹0 spent today.",
          reply: "₹0 spent today.",
          provider: "gemini",
          model: "gemini-4-hydrogen",
          latencyMs: 140,
          inputTokens: 10,
          outputTokens: 10,
        },
      ],
      {
        ...makeRuntime((p) => {
          capturedSynthPrompt = p;
        }),
      } as never,
    );

    assert.ok(
      capturedSynthPrompt.startsWith(
        "Your display name is FRIDAY. Always refer to yourself as FRIDAY when asked your name.",
      ),
    );
    assert.ok(
      capturedSynthPrompt.includes("You are FRIDAY synthesizing completed"),
    );

    const commutePrompt = buildCommuteInterviewSystemPrompt({
      assistantName: "ATLAS",
      preferredAddress: "Sir",
      targetRole: "Staff AI Engineer",
    });
    assert.ok(
      commutePrompt.startsWith(
        "Your display name is ATLAS. Always refer to yourself as ATLAS when asked your name.",
      ),
    );
    assert.ok(
      commutePrompt.includes(
        "You are ATLAS, conducting a focused, hands-free Commute Voice Mock Interview",
      ),
    );

    const trainingSources: TrainingSourcesPayload = {
      nextVersion: 2,
      paused: false,
      assistantName: "ATLAS",
      preferredAddress: "Boss",
      persona: {
        version: 2,
        systemPrompt: "You are {{ASSISTANT_NAME}}, concise OS.",
        changeSummary: "v2",
      },
      personaRules: [{ id: "r1", scope: "global", ruleText: "Be concise." }],
      resume: null,
      memoriesByCategory: {},
      feedbackSamples: [
        {
          feedbackId: "fb1",
          messageId: "m1",
          agentName: "OpsAgent",
          rating: -1,
          correction: "Keep it to 2 bullets.",
          userPrompt: "What tasks?",
          assistantReply: "Here are ten lines...",
        },
      ],
    };

    const dossier = buildFallbackMasterDossier(trainingSources);
    assert.ok(
      dossier.includes(
        "Your display name is ATLAS. Always refer to yourself as ATLAS when asked your name.",
      ),
    );
    assert.ok(dossier.includes("You are ATLAS, concise OS."));
    assert.equal(dossier.includes("{{ASSISTANT_NAME}}"), false);

    let capturedRewritePrompt = "";
    const datasets = await compileSftAndDpoDatasets(trainingSources, dossier, {
      geminiKeyOverride: "test-key",
      fetchImpl: async (_input, init) => {
        capturedRewritePrompt = String(init?.body ?? "");
        return new Response(
          JSON.stringify({
            candidates: [
              {
                content: {
                  parts: [{ text: "ATLAS: 1. Ship v11.1\n2. Verify checks." }],
                },
              },
            ],
          }),
          { status: 200, headers: { "Content-Type": "application/json" } },
        );
      },
    });
    assert.ok(
      capturedRewritePrompt.includes(
        "Rewrite the rejected ATLAS assistant reply",
      ),
    );
    assert.equal(capturedRewritePrompt.includes("{{ASSISTANT_NAME}}"), false);
    assert.ok(datasets.sftJsonl.includes("ATLAS"));
    assert.ok(datasets.dpoJsonl.includes("ATLAS"));
  });

  it("ignores active assistantName when extracting user preferredAddress", () => {
    assert.equal(
      extractPreferredAddressFromText("Call me FRIDAY", "FRIDAY"),
      null,
    );
    assert.equal(
      extractPreferredAddressFromText("Call me JARVIS", "ATLAS"),
      null,
    );
    assert.equal(
      extractPreferredAddressFromText("Call me Boss", "ATLAS"),
      "Boss",
    );
  });

  it("renders dynamic assistantName headers and signatures in Telegram and Smart templates", () => {
    const scheduleCard = buildScheduleWindowCard({
      name: "Evening Gym",
      daysLabel: "Mon, Wed, Fri",
      timeLabel: "19:30 IST",
      assistantName: "NOVA",
    });
    assert.ok(scheduleCard.includes("<b>NOVA · Evening Gym</b>"));
    assert.ok(scheduleCard.includes("<i>— NOVA</i>"));

    const briefingCard = buildMorningBriefingCard({
      dateLabel: "Tue, Dec 8",
      assistantName: "ATLAS",
    });
    assert.ok(briefingCard.includes("<b>MORNING COMMAND BRIEFING</b>"));
    assert.ok(briefingCard.includes("<i>— ATLAS</i>"));

    const reminderCard = buildReminderNudgeCard({
      kind: "reminder",
      title: "FRIDAY REMINDER",
      body: "Push PR before standup",
      assistantName: "FRIDAY",
    });
    assert.ok(reminderCard.includes("<b>FRIDAY REMINDER</b>"));
    assert.ok(reminderCard.includes("<i>— FRIDAY</i>"));

    const proposalCard = buildPendingProposalCard({
      kind: "create_task",
      summary: "Ship custom assistant name",
      assistantName: "NOVA",
    });
    assert.ok(proposalCard.includes("<i>— NOVA</i>"));

    const smartBriefing = renderSmartTemplate(
      "DAILY_COMMAND_BRIEFING",
      {
        salutation: "Boss",
        assistantName: "ATLAS",
        tasks: [],
        habits: [],
      },
      "telegram",
    );
    assert.ok(smartBriefing.text.includes("<b>MORNING COMMAND — Boss</b>"));
    assert.ok(smartBriefing.text.includes("<i>— ATLAS</i>"));
  });
});
