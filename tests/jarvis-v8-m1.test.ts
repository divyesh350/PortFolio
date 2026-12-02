/**
 * @file jarvis-v8-m1.test.ts
 * @description Automated unit tests for JARVIS v8 Milestone 1:
 *              - JarvisSettings v8 columns (`preferredAddress`, `googleCalendarSyncId`, `googleConnectedEmail`)
 *              - Dynamic user salutation interpolation + top-precedence [LEARNED OPERATING RULES]
 *              - Rule-detector salutation capture (`"call me Boss"`)
 *              - 3-step fuzzy entity resolution (`entity-resolver.ts`) + Redis `jarvis:pending-slot:<channel>`
 *              - Full-field patch tools (`updateTask`, `updateWorkspaceProject`, `updateLifeGoal`, `updateHabitDefinition`)
 *              - `gemini-4-hydrogen` ops primary + `0.1` temperature + tool-capable voice routing
 *              - Strengthened `applyOutboundReplyGuards` + single forced-tool retry
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AIMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  applyOutboundReplyGuards,
  detectUnverifiedMutationClaim,
  handleTestChatSubmission,
} from "../src/server/jarvis/chat-service";
import {
  buildDefaultPersonaPrompt,
  resolveUserSalutation,
} from "../src/server/jarvis/default-persona";
import { runOpsAgentNode } from "../src/server/jarvis/graph/agents/ops-agent";
import { runVoiceAgentNode } from "../src/server/jarvis/graph/agents/voice-agent";
import { preRouteTurn } from "../src/server/jarvis/graph/planner";
import type { JarvisGraphRuntimeContext } from "../src/server/jarvis/graph/state";
import type { HotCacheRedisClient } from "../src/server/jarvis/hot-cache";
import {
  computeEntitySimilarity,
  getPendingActionSlot,
  getPendingSlotRedisKey,
  matchPendingSlotCandidate,
  resolveEntityByFuzzyTitle,
  savePendingActionSlot,
} from "../src/server/jarvis/life-os/entity-resolver";
import { approveProposal } from "../src/server/jarvis/proposal-repository";
import { detectAndPersistPersonaRule } from "../src/server/jarvis/rag/rule-detector";
import {
  createRoutedChatModel,
  PROFILE_DEFAULT_TEMPERATURE,
  PROFILE_ROUTES,
} from "../src/server/jarvis/router/model-factory";
import {
  dispatchTool,
  type ToolExecutionContext,
} from "../src/server/jarvis/tool-orchestrator";
import { buildCommuteInterviewSystemPrompt } from "../src/server/jarvis/voice/interview-service";
import {
  getJarvisSettings,
  parseJarvisSettingsRecord,
  updateGoogleWorkspaceSettings,
  updatePreferredAddress,
} from "../src/server/jarvis/voice-settings-repository";

function createFakeRedis(): {
  client: HotCacheRedisClient;
  store: Map<string, { value: unknown; ex?: number }>;
} {
  const store = new Map<string, { value: unknown; ex?: number }>();
  const client: HotCacheRedisClient = {
    async mget<TData extends unknown[] = unknown[]>(...keys: string[]) {
      return keys.map((k) => store.get(k)?.value ?? null) as TData;
    },
    async set(key: string, value: unknown, opts?: { ex: number }) {
      store.set(key, { value, ex: opts?.ex });
      return "OK";
    },
    async del(...keys: string[]) {
      let deleted = 0;
      for (const k of keys) {
        if (store.delete(k)) deleted++;
      }
      return deleted;
    },
  };
  return { client, store };
}

describe("JARVIS v8 M1.1 & M1.2: Settings, Salutation Override & Prompt Precedence", () => {
  it("parses and updates preferredAddress and Google Workspace fields without clobbering voice/orchestration", async () => {
    let storedRow: Record<string, unknown> = {
      id: "default",
      activeVoiceProvider: "murf",
      activeVoiceId: "Gordon",
      voiceCallAutoSend: true,
      modelPreferences: null,
      orchestrationMode: "auto",
      maxParallelAgents: 4,
      ragTopK: 4,
      murfMonthlyCharCap: 100000,
      reserveMurfForLiveCall: true,
      pairedEdgeVoiceId: "en-GB-RyanNeural",
      preferredAddress: null,
      googleCalendarSyncId: null,
      googleConnectedEmail: null,
    };

    const mockPrisma = {
      jarvisSettings: {
        findUnique: async () => storedRow as never,
        upsert: async (args: {
          where: { id: string };
          update: unknown;
          create: unknown;
        }) => {
          const update = (args.update ?? {}) as Record<string, unknown>;
          storedRow = { ...storedRow, ...update };
          return storedRow as never;
        },
      },
    };

    const updatedAddr = await updatePreferredAddress("Boss", mockPrisma);
    assert.equal(updatedAddr.preferredAddress, "Boss");
    assert.equal(updatedAddr.activeVoiceId, "Gordon");
    assert.equal(updatedAddr.reserveMurfForLiveCall, true);

    const updatedGoogle = await updateGoogleWorkspaceSettings(
      {
        googleConnectedEmail: "divyesh@example.com",
        googleCalendarSyncId: "jarvis_cal_123",
      },
      mockPrisma,
    );
    assert.equal(updatedGoogle.preferredAddress, "Boss");
    assert.equal(updatedGoogle.googleConnectedEmail, "divyesh@example.com");
    assert.equal(updatedGoogle.googleCalendarSyncId, "jarvis_cal_123");

    const parsed = parseJarvisSettingsRecord(storedRow);
    assert.equal(parsed?.preferredAddress, "Boss");
    assert.equal(parsed?.googleConnectedEmail, "divyesh@example.com");
    assert.equal(resolveUserSalutation(parsed), "Boss");
    assert.equal(resolveUserSalutation(null), "Divyesh");
    assert.match(buildDefaultPersonaPrompt("Boss"), /for Boss\./);

    const loaded = await getJarvisSettings(mockPrisma);
    assert.equal(loaded.preferredAddress, "Boss");
  });

  it("places [USER SALUTATION] and [LEARNED OPERATING RULES] at top of specialist prompts before base instructions", async () => {
    let capturedOpsPrompt = "";
    let capturedVoicePrompt = "";

    const baseRuntime = (
      promptSink: (p: string) => void,
    ): JarvisGraphRuntimeContext => ({
      definedHabitNames: [],
      maxParallelAgents: 2,
      ragTopK: 4,
      hotContext: {
        persona: {
          id: "p1",
          version: 1,
          systemPrompt: "Default persona",
          changeSummary: "init",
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
          id: "default",
          activeVoiceProvider: "edge",
          activeVoiceId: null,
          voiceCallAutoSend: true,
          modelPreferences: null,
          orchestrationMode: "auto",
          maxParallelAgents: 4,
          ragTopK: 4,
          murfMonthlyCharCap: 100000,
          reserveMurfForLiveCall: false,
          pairedEdgeVoiceId: "en-US-ChristopherNeural",
          preferredAddress: "Boss",
        },
        personaRules: [
          {
            id: "r_boss",
            ruleText: "Always keep replies under 3 bullets.",
            scope: "global",
          },
        ],
        cacheStatus: "hit",
      },
      createModelFn: async () => ({
        primaryCandidate: {
          provider: "gemini",
          model: "gemini-4-hydrogen",
          baseURL: "",
          thinkingLevel: "low",
        },
        candidates: [],
        model: {
          invoke: async (msgs: Array<{ content?: unknown }>) => {
            promptSink(String(msgs[0]?.content ?? ""));
            return new AIMessage("Ready, Boss.") as never;
          },
        } as never,
      }),
    });

    await runOpsAgentNode(
      {
        userInput: "Check tasks",
        channel: "web",
        recentSummary: "",
        preRoutedEntry: "pre_router_ops",
        tasks: [],
        activeTask: {
          id: "t1",
          agent: "OpsAgent",
          label: "Ops",
          instruction: "Check tasks",
          thinkingLevel: "low",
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
      },
      {
        configurable: {
          ctx: baseRuntime((p) => {
            capturedOpsPrompt = p;
          }),
        },
      },
    );

    await runVoiceAgentNode(
      {
        userInput: "How am I doing?",
        channel: "voice",
        recentSummary: "",
        preRoutedEntry: "pre_router_voice",
        tasks: [],
        activeTask: {
          id: "t2",
          agent: "VoiceAgent",
          label: "Voice",
          instruction: "How am I doing?",
          thinkingLevel: "low",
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
      },
      {
        configurable: {
          ctx: baseRuntime((p) => {
            capturedVoicePrompt = p;
          }),
        },
      },
    );

    const salIdx = capturedOpsPrompt.indexOf("[USER SALUTATION]");
    const rulesIdx = capturedOpsPrompt.indexOf("[LEARNED OPERATING RULES]");
    const baseIdx = capturedOpsPrompt.indexOf("You are JARVIS OpsAgent");
    assert.ok(salIdx === 0, "Ops prompt should begin with [USER SALUTATION]");
    assert.ok(
      rulesIdx > salIdx && rulesIdx < baseIdx,
      "[LEARNED OPERATING RULES] must precede OpsAgent base prompt",
    );
    assert.match(capturedOpsPrompt, /Address the user strictly as "Boss"/);
    assert.match(capturedOpsPrompt, /WHEN TO DO WHAT/);
    assert.match(capturedOpsPrompt, /for Boss\./);
    assert.equal(capturedVoicePrompt.indexOf("[USER SALUTATION]"), 0);
    assert.match(capturedVoicePrompt, /ask Boss to confirm/i);

    const interviewPrompt = buildCommuteInterviewSystemPrompt({
      preferredAddress: "Sir",
      targetRole: "Staff AI Engineer",
    });
    assert.match(interviewPrompt, /for Sir preparing for/i);
    assert.match(interviewPrompt, /If Sir just answered/i);
  });

  it("rule-detector captures addressing preference ('call me Boss') and persists preferredAddress", async () => {
    let savedPreferred: string | null = null;
    let invalidated = false;
    const rules: Array<{
      id: string;
      ruleText: string;
      scope: string;
      isActive: boolean;
    }> = [];

    const mockPrisma = {
      jarvisSettings: {
        findUnique: async () => ({
          id: "default",
          activeVoiceProvider: "edge",
          activeVoiceId: null,
          voiceCallAutoSend: true,
          preferredAddress: savedPreferred,
        }),
        upsert: async ({
          update,
        }: {
          update: { preferredAddress?: string | null };
        }) => {
          savedPreferred = update.preferredAddress ?? null;
          return {
            id: "default",
            activeVoiceProvider: "edge",
            activeVoiceId: null,
            voiceCallAutoSend: true,
            preferredAddress: savedPreferred,
          };
        },
      },
      personaRule: {
        findMany: async () => rules,
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn({
          personaRule: {
            create: async ({
              data,
            }: {
              data: { ruleText: string; scope: string };
            }) => {
              const row = {
                id: `rule_${rules.length + 1}`,
                ruleText: data.ruleText,
                scope: data.scope,
                isActive: true,
                sourceMessageId: null,
                supersededById: null,
                createdAt: new Date(),
                updatedAt: new Date(),
              };
              rules.push(row);
              return row;
            },
            updateMany: async () => ({ count: 0 }),
          },
        }),
    };

    const res = await detectAndPersistPersonaRule(
      "From now on, call me Boss",
      "Understood, Boss.",
      {
        prismaOverride: mockPrisma,
        invalidateCachesFn: async () => {
          invalidated = true;
        },
        classifyFn: async () => ({
          detected: true,
          ruleText: 'Address the user as "Boss".',
          scope: "global",
          supersedeRuleIds: [],
          preferredAddress: "Boss",
        }),
      },
    );

    assert.equal(savedPreferred, "Boss");
    assert.equal(res.preferredAddress, "Boss");
    assert.ok(res.savedRule);
    assert.equal(invalidated, true);
  });
});

describe("JARVIS v8 M1.3: Fuzzy Entity Resolver & Redis Pending Slot", () => {
  it("auto-binds strong single fuzzy matches and strips stop words", () => {
    const score = computeEntitySimilarity(
      "my task system design",
      "System Design — Kafka & Redis Prep",
    );
    assert.ok(score >= 0.62, `Expected >= 0.62, got ${score}`);

    const res = resolveEntityByFuzzyTitle("task", "system design", [
      { id: "t1", title: "System Design — Kafka & Redis Prep", status: "todo" },
      { id: "t2", title: "Buy groceries", status: "todo" },
    ]);
    assert.equal(res.status, "matched");
    assert.equal(res.matched?.id, "t1");
  });

  it("flags ambiguous top candidates, persists Redis pending-slot, and completes on 1-word follow-up", async () => {
    const { client: fakeRedis, store } = createFakeRedis();
    const tasks = [
      {
        id: "task_mez_1",
        title: "Mezudion MVP Launch",
        description: null,
        status: "todo",
        priority: "medium",
        projectTag: "mezudion",
        dueDate: null,
        estimatedMinutes: null,
        workspaceProjectId: null,
        goalId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
      {
        id: "task_mez_2",
        title: "Mezudion Marketing Site",
        description: null,
        status: "todo",
        priority: "medium",
        projectTag: "mezudion",
        dueDate: null,
        estimatedMinutes: null,
        workspaceProjectId: null,
        goalId: null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const savedMessages: Array<{ role: string; content: string }> = [];

    const mockPrisma = {
      jarvisMessage: {
        findFirst: async () => null,
        findMany: async () => [],
        findUnique: async () => null,
        create: async ({
          data,
        }: {
          data: { role: string; content: string };
        }) => {
          savedMessages.push(data);
          return {
            id: `m_${savedMessages.length}`,
            ...data,
            createdAt: new Date(),
          };
        },
        update: async () => ({}),
      },
      jarvisProposal: {
        findUnique: async () => null,
        findFirst: async () => null,
        findMany: async () => [],
        create: async () => {
          throw new Error("unused");
        },
        update: async () => {
          throw new Error("unused");
        },
        updateMany: async () => ({ count: 0 }),
      },
      jarvisTask: {
        findMany: async () => tasks,
        findUnique: async ({ where }: { where: { id: string } }) =>
          tasks.find((t) => t.id === where.id) ?? null,
        findFirst: async () => null,
        create: async () => {
          throw new Error("should not create");
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = tasks.findIndex((t) => t.id === where.id);
          tasks[idx] = { ...tasks[idx]!, ...data };
          return tasks[idx]!;
        },
      },
      taskSubtask: { findMany: async () => [] },
      workspaceProject: { findMany: async () => [] },
      lifeArea: { findMany: async () => [] },
      lifeGoal: { findMany: async () => [] },
      jarvisSettings: {
        findUnique: async () => null,
        upsert: async () => ({}),
      },
    };

    const ctx: ToolExecutionContext = {
      hasUserAnswer: true,
      channel: "web",
      prisma: mockPrisma as never,
      pendingSlotRedis: fakeRedis,
      createdProposals: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    };

    const firstOut = (await dispatchTool(
      "completeTask",
      JSON.stringify({ query: "Mezudion" }),
      ctx,
    )) as { needsDisambiguation?: boolean; options?: string[] };

    assert.equal(firstOut.needsDisambiguation, true);
    assert.ok(ctx.pendingQuestion);
    assert.equal(ctx.pendingQuestion.options.length, 2);
    assert.equal(
      ctx.pendingQuestion.options.some((o) => o.includes("task_mez")),
      false,
    );

    const slot = await getPendingActionSlot("web", fakeRedis);
    assert.ok(slot);
    assert.equal(store.get(getPendingSlotRedisKey("web"))?.ex, 600);
    assert.deepEqual(slot.candidateIds, ["task_mez_1", "task_mez_2"]);

    // 1-word follow-up completes the queued mutation without hitting an LLM
    const followUp = await handleTestChatSubmission("Marketing", {
      prisma: mockPrisma as never,
      channel: "web",
      pendingSlotRedis: fakeRedis,
      forceAutoMode: true,
    });

    assert.equal(followUp.model, "pending-slot");
    assert.equal(tasks[1]!.status, "completed");
    assert.equal(tasks[0]!.status, "todo");
    assert.equal(await getPendingActionSlot("web", fakeRedis), null);

    // Direct match helper unit verification
    await savePendingActionSlot(
      "telegram",
      {
        toolName: "updateTask",
        domain: "task",
        partialArgs: { priority: "urgent" },
        candidateIds: ["task_mez_1", "task_mez_2"],
        candidates: tasks.map((t) => ({ id: t.id, title: t.title })),
        createdAt: new Date().toISOString(),
      },
      fakeRedis,
    );
    const tgSlot = await getPendingActionSlot("telegram", fakeRedis);
    assert.equal(
      matchPendingSlotCandidate("Launch", tgSlot!)?.id,
      "task_mez_1",
    );
  });
});

describe("JARVIS v8 M1.4: Full-Field Patch Tools & Duplicate Prevention", () => {
  it("updates tasks, projects, goals (immediate + target proposal), habits, and deduplicates createTask", async () => {
    const areas = [
      {
        id: "area_career",
        slug: "career",
        name: "Career",
        icon: "briefcase",
        colorToken: "gold",
        description: null,
        sortOrder: 0,
        isArchived: false,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const projects = [
      {
        id: "proj_1",
        title: "ProInfra Platform",
        summary: "Cloud infra",
        status: "active",
        priority: "medium",
        targetDate: null as Date | null,
        areaId: null as string | null,
        goalId: null as string | null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const goals = [
      {
        id: "goal_1",
        title: "Staff Engineer Role",
        kind: "custom",
        horizon: "mid",
        goalType: "numeric",
        status: "active",
        target: 100,
        current: 40,
        unit: "%",
        note: null,
        targetDate: null as Date | null,
        areaId: null as string | null,
        parentGoalId: null as string | null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const tasks = [
      {
        id: "task_1",
        title: "System Design — Distributed Cache",
        description: null as string | null,
        status: "todo",
        priority: "medium",
        projectTag: "career",
        dueDate: null as Date | null,
        estimatedMinutes: null as number | null,
        workspaceProjectId: null as string | null,
        goalId: null as string | null,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const subtasks: Array<{
      id: string;
      taskId: string;
      title: string;
      isCompleted: boolean;
      sortOrder: number;
      createdAt: Date;
    }> = [];
    const habits = [
      {
        id: "hab_1",
        name: "Morning Gym",
        description: null as string | null,
        targetDays: 6,
        cadence: "daily",
        scheduledDays: ["mon", "tue", "wed", "thu", "fri", "sat", "sun"],
        targetPerWeek: 7,
        areaId: null as string | null,
        goalId: null as string | null,
        isActive: true,
        sortOrder: 0,
        createdAt: new Date(),
        updatedAt: new Date(),
      },
    ];
    const habitLogs = [
      {
        id: "hl_1",
        habitName: "Morning Gym",
        logDate: new Date(),
        date: new Date(),
        completed: true,
        notes: null,
      },
    ];
    const proposals: Array<Record<string, unknown>> = [];

    const mockPrisma = {
      lifeArea: {
        findMany: async () => areas,
        findUnique: async ({
          where,
        }: {
          where: { id?: string; slug?: string };
        }) =>
          areas.find((a) => a.id === where.id || a.slug === where.slug) ?? null,
      },
      workspaceProject: {
        findMany: async () => projects,
        findUnique: async ({ where }: { where: { id: string } }) =>
          projects.find((p) => p.id === where.id) ?? null,
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = projects.findIndex((p) => p.id === where.id);
          projects[idx] = { ...projects[idx]!, ...data };
          return projects[idx]!;
        },
      },
      lifeGoal: {
        findMany: async () => goals,
        findUnique: async ({ where }: { where: { id: string } }) =>
          goals.find((g) => g.id === where.id) ?? null,
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = goals.findIndex((g) => g.id === where.id);
          goals[idx] = { ...goals[idx]!, ...data };
          return goals[idx]!;
        },
      },
      jarvisTask: {
        findMany: async () => tasks,
        findUnique: async ({ where }: { where: { id: string } }) =>
          tasks.find((t) => t.id === where.id) ?? null,
        create: async () => {
          throw new Error("Duplicate task should not be created");
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = tasks.findIndex((t) => t.id === where.id);
          tasks[idx] = { ...tasks[idx]!, ...data };
          return tasks[idx]!;
        },
      },
      taskSubtask: {
        findMany: async () => subtasks,
        findUnique: async ({ where }: { where: { id: string } }) =>
          subtasks.find((s) => s.id === where.id) ?? null,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `sub_${subtasks.length + 1}`,
            taskId: String(data.taskId),
            title: String(data.title),
            isCompleted: Boolean(data.isCompleted),
            sortOrder: Number(data.sortOrder ?? 0),
            createdAt: new Date(),
          };
          subtasks.push(row);
          return row;
        },
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = subtasks.findIndex((s) => s.id === where.id);
          subtasks[idx] = { ...subtasks[idx]!, ...data };
          return subtasks[idx]!;
        },
      },
      habitDefinition: {
        findMany: async () => habits,
        findFirst: async ({ where }: { where: { id?: string } }) =>
          habits.find((h) => h.id === where.id) ?? null,
        update: async ({
          where,
          data,
        }: {
          where: { id: string };
          data: Record<string, unknown>;
        }) => {
          const idx = habits.findIndex((h) => h.id === where.id);
          habits[idx] = { ...habits[idx]!, ...data };
          return habits[idx]!;
        },
      },
      habitLog: {
        upsert: async () => habitLogs[0]!,
        findMany: async () => habitLogs,
        updateMany: async ({
          where,
          data,
        }: {
          where: { habitName: string };
          data: { habitName: string };
        }) => {
          let count = 0;
          for (const log of habitLogs) {
            if (log.habitName === where.habitName) {
              log.habitName = data.habitName;
              count++;
            }
          }
          return { count };
        },
      },
      jarvisProposal: {
        findUnique: async ({ where }: { where: { id: string } }) =>
          proposals.find((p) => p.id === where.id) ?? null,
        findFirst: async () => null,
        findMany: async () => proposals,
        create: async ({ data }: { data: Record<string, unknown> }) => {
          const row = {
            id: `prop_${proposals.length + 1}`,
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
          if (where.id) {
            const idx = proposals.findIndex(
              (p) => p.id === where.id && p.status === where.status,
            );
            if (idx === -1) return { count: 0 };
            proposals[idx] = { ...proposals[idx]!, ...data };
            return { count: 1 };
          }
          return { count: 0 };
        },
      },
      financeEntry: { findMany: async () => [] },
    };

    const ctx: ToolExecutionContext = {
      hasUserAnswer: true,
      channel: "web",
      prisma: mockPrisma as never,
      createdProposals: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    };

    // 1. createTask duplicate guard updates existing instead of throwing on create
    const dedupRes = (await dispatchTool(
      "createTask",
      JSON.stringify({ title: "Distributed Cache", priority: "High" }),
      ctx,
    )) as { deduplicated?: boolean };
    assert.equal(dedupRes.deduplicated, true);
    assert.equal(tasks[0]!.priority, "high");

    // 2. updateTask full-field patch + subtask add + toggle
    const taskRes = (await dispatchTool(
      "updateTask",
      JSON.stringify({
        queryOrId: "system design",
        status: "in_progress",
        estimatedMinutes: 90,
        projectQuery: "proinfra",
        addSubtasks: ["Draw architecture diagram"],
      }),
      ctx,
    )) as { success?: boolean; task?: { status?: string } };
    assert.equal(taskRes.success, true);
    assert.equal(tasks[0]!.status, "in_progress");
    assert.equal(tasks[0]!.estimatedMinutes, 90);
    assert.equal(tasks[0]!.workspaceProjectId, "proj_1");
    assert.equal(subtasks.length, 1);

    await dispatchTool(
      "updateTask",
      JSON.stringify({
        queryOrId: "system design",
        toggleSubtaskTitle: "architecture diagram",
      }),
      ctx,
    );
    assert.equal(subtasks[0]!.isCompleted, true);

    // 3. updateWorkspaceProject
    const projRes = (await dispatchTool(
      "updateWorkspaceProject",
      JSON.stringify({
        queryOrId: "proinfra",
        priority: "urgent",
        areaSlug: "career",
        goalQuery: "staff engineer",
      }),
      ctx,
    )) as { success?: boolean };
    assert.equal(projRes.success, true);
    assert.equal(projects[0]!.priority, "urgent");
    assert.equal(projects[0]!.areaId, "area_career");
    assert.equal(projects[0]!.goalId, "goal_1");

    // 4. updateLifeGoal: current writes immediately; target queues JarvisProposal & applies on approval
    const goalRes = (await dispatchTool(
      "updateLifeGoal",
      JSON.stringify({
        queryOrId: "staff engineer",
        current: 65,
        status: "on_track",
        target: 120,
      }),
      ctx,
    )) as {
      proposed?: boolean;
      immediateUpdated?: boolean;
      proposalId?: string;
    };
    assert.equal(goalRes.proposed, true);
    assert.equal(goalRes.immediateUpdated, true);
    assert.equal(goals[0]!.current, 65);
    assert.equal(goals[0]!.status, "on_track");
    assert.equal(goals[0]!.target, 100); // target NOT overwritten until approved

    const approved = await approveProposal(goalRes.proposalId!, {
      prisma: mockPrisma as never,
    });
    assert.equal(approved.ok, true);
    assert.equal(goals[0]!.target, 120);

    // 5. updateHabitDefinition renames habit + syncs HabitLog
    const habitRes = (await dispatchTool(
      "updateHabitDefinition",
      JSON.stringify({
        habitQuery: "gym",
        name: "Strength Training",
        cadence: "weekdays",
      }),
      ctx,
    )) as { success?: boolean };
    assert.equal(habitRes.success, true);
    assert.equal(habits[0]!.name, "Strength Training");
    assert.equal(habits[0]!.cadence, "weekdays");
    assert.equal(habitLogs[0]!.habitName, "Strength Training");
  });
});

describe("JARVIS v8 M1.5: Ops Primary Model, Tool-Capable Voice Routing & Anti-Hallucination Shield", () => {
  it("promotes gemini-4-hydrogen on ops and defaults tool-calling specialists to temperature 0.1", async () => {
    assert.equal(PROFILE_ROUTES.ops[0]?.provider, "gemini");
    assert.equal(PROFILE_ROUTES.ops[0]?.model, "gemini-4-hydrogen");
    assert.equal(PROFILE_ROUTES.ops[0]?.thinkingLevel, "low");
    assert.equal(PROFILE_DEFAULT_TEMPERATURE.ops, 0.1);
    assert.equal(PROFILE_DEFAULT_TEMPERATURE.finance, 0.1);
    assert.equal(PROFILE_DEFAULT_TEMPERATURE.brain, 0.1);
    assert.equal(PROFILE_DEFAULT_TEMPERATURE.research, 0.1);

    let capturedTemp: number | undefined;
    await createRoutedChatModel("ops", {
      resolvedKeys: {
        groq: null,
        gemini: "AIzaFakeKey123456",
        mistral: null,
        openrouter: null,
      },
      isCoolingDownFn: async () => false,
      buildCandidateModelFn: (_c, _k, opts) => {
        capturedTemp = opts.temperature;
        return {
          invoke: async () => new AIMessage("ok"),
        } as unknown as BaseChatModel;
      },
    });
    assert.equal(capturedTemp, 0.1);
  });

  it("routes voice action/query intents to tool-capable OpsAgent/Planner and keeps pure chat on VoiceAgent", () => {
    const pureChat = preRouteTurn("How are you doing today?", "voice", []);
    assert.equal(pureChat?.entry, "pre_router_voice");
    assert.equal(pureChat?.tasks[0]?.agent, "VoiceAgent");

    for (const q of [
      "What tasks do I have?",
      "Check my Google Calendar for today",
      "Check my unread Gmail messages",
      "Update system design task priority to urgent",
      "What is my project status summary?",
    ]) {
      const routed = preRouteTurn(q, "voice", []);
      assert.equal(
        routed?.entry,
        "pre_router_ops",
        `Expected OpsAgent for "${q}"`,
      );
      assert.equal(routed?.tasks[0]?.agent, "OpsAgent");
    }

    const financeVoice = preRouteTurn(
      "I spent 450 rupees on lunch",
      "voice",
      [],
    );
    assert.equal(financeVoice, null);
  });

  it("blocks unverified past-tense mutation claims across domains and triggers single forced-tool retry", async () => {
    const hallucinated = [
      "I've updated your task status to completed.",
      "I logged your gym habit for today.",
      "I've updated the workspace project priority to urgent.",
      "I scheduled the calendar meeting for tomorrow at 10 AM.",
      "I drafted an email reply in Gmail for you.",
    ];

    for (const lie of hallucinated) {
      const violation = detectUnverifiedMutationClaim(lie, {
        verifiedApprovalExecuted: false,
        executedTools: [],
      });
      assert.ok(violation, `Expected violation for "${lie}"`);
      const guarded = applyOutboundReplyGuards(lie, {
        verifiedApprovalExecuted: false,
        executedTools: [],
      });
      assert.match(
        guarded,
        /did not/i,
        `Expected honest fallback for "${lie}"`,
      );
    }

    // Verified tool receipt passes cleanly
    const verifiedCalendar = applyOutboundReplyGuards(
      "I scheduled the calendar meeting for tomorrow at 10 AM.",
      {
        verifiedApprovalExecuted: false,
        executedTools: [
          {
            name: "createCalendarEvent",
            args: { title: "Sync" },
            result: { success: true },
          },
        ],
      },
    );
    assert.equal(
      verifiedCalendar,
      "I scheduled the calendar meeting for tomorrow at 10 AM.",
    );

    // Forced-tool retry runs once when graph returns hallucinated mutation with 0 executed tools
    let graphCalls = 0;
    const mockPrisma = {
      jarvisMessage: {
        findFirst: async () => null,
        findMany: async () => [],
        findUnique: async () => null,
        create: async ({
          data,
        }: {
          data: { role: string; content: string };
        }) => ({
          id: `msg_${Math.random()}`,
          ...data,
          createdAt: new Date(),
        }),
        update: async () => ({}),
      },
      jarvisProposal: {
        findUnique: async () => null,
        findFirst: async () => null,
        findMany: async () => [],
        create: async () => {
          throw new Error("unused");
        },
        update: async () => {
          throw new Error("unused");
        },
        updateMany: async () => ({ count: 0 }),
      },
      lifeGoal: { findMany: async () => [] },
      habitDefinition: { findMany: async () => [] },
      scheduleWindow: { findMany: async () => [] },
      jarvisSettings: {
        findUnique: async () => null,
        upsert: async () => ({}),
      },
    };

    const retryRes = await handleTestChatSubmission(
      "Update system design task priority to urgent",
      {
        prisma: mockPrisma as never,
        forceAutoMode: true,
        skipFactExtraction: true,
        enableHallucinationRetry: true,
        runGraphFn: async () => {
          graphCalls++;
          if (graphCalls === 1) {
            return {
              reply: "I've updated your System Design task priority to urgent.",
              executedTools: [],
              createdProposals: [],
              mutatedDomains: [],
              verifiedApprovalExecuted: false,
              pendingQuestion: null,
              provider: "gemini",
              model: "gemini-4-hydrogen",
              latencyMs: 10,
              routeTrace: {
                mode: "auto",
                channel: "web",
                entry: "pre_router_ops",
                plan: [],
                agents: [],
              },
            };
          }
          return {
            reply: "Updated System Design priority to urgent.",
            executedTools: [
              {
                name: "updateTask",
                args: { queryOrId: "system design", priority: "urgent" },
                result: { success: true, task: { title: "System Design" } },
              },
            ],
            createdProposals: [],
            mutatedDomains: ["tasks"],
            verifiedApprovalExecuted: false,
            pendingQuestion: null,
            provider: "gemini",
            model: "gemini-4-hydrogen",
            latencyMs: 15,
            routeTrace: {
              mode: "auto",
              channel: "web",
              entry: "pre_router_ops",
              plan: [],
              agents: [],
            },
          };
        },
      },
    );

    assert.equal(graphCalls, 2);
    assert.equal(retryRes.reply, "Updated System Design priority to urgent.");
    assert.ok(retryRes.mutatedDomains?.includes("tasks"));
  });
});
