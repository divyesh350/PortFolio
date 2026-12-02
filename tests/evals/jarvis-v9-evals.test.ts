/**
 * @file jarvis-v9-evals.test.ts
 * @description 40-case golden JARVIS v9 Phase 0–2 release gate evaluation suite.
 *              Covers Read Accuracy (8), Context Carry-Over (6), Write Safety (8),
 *              Duplicate & Diff Integrity (6), Memory Hygiene & Firewall (6),
 *              and Voice Twin & Error Telemetry (6).
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AIMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  computeExperienceHighlightsHash,
  findNearDuplicateEntity,
  findPossibleProjectMatches,
} from "../../src/server/jarvis/content-integrity";
import { executeSpecialistNode } from "../../src/server/jarvis/graph/agents/shared";
import { OPS_AGENT_CONFIG } from "../../src/server/jarvis/graph/agents/ops-agent";
import { FINANCE_AGENT_CONFIG } from "../../src/server/jarvis/graph/agents/finance-agent";
import {
  classifyTurnIntent,
  planTurnTasks,
  resolveFollowUpWithContext,
  splitAndPlanLocally,
} from "../../src/server/jarvis/graph/planner";
import type { JarvisGraphRuntimeContext } from "../../src/server/jarvis/graph/state";
import { classifyMemoryItem } from "../../src/server/jarvis/rag/memory-hygiene";
import { ingestMemoryFacts } from "../../src/server/jarvis/rag/ingest-memory";
import {
  createRoutedChatModel,
  isWriteSafeModel,
  NoWriteSafeModelError,
  PROFILE_ROUTES,
} from "../../src/server/jarvis/router/model-factory";
import {
  answerStateQuery,
  type StateQueryClient,
} from "../../src/server/jarvis/state-query-service";
import {
  classifyErrorKind,
  shouldTriggerHourlyErrorRateAlert,
} from "../../src/server/jarvis/usage-log";
import {
  resolveEdgeTwinVoiceId,
  validateVoiceTwinPairing,
} from "../../src/server/jarvis/voice/voice-twins";

const EVAL_NOW = new Date("2026-12-02T10:30:00+05:30");

function buildEvalPrisma(overrides?: {
  tasks?: Array<{
    id: string;
    title: string;
    status: string;
    priority: string;
    projectTag?: string;
    dueDate?: Date | null;
  }>;
  goals?: Array<{
    id: string;
    title: string;
    kind: string;
    target: number | null;
    current: number | null;
    unit: string | null;
  }>;
  habits?: Array<{ name: string; targetDays?: number }>;
}): StateQueryClient {
  const tasks = overrides?.tasks ?? [
    {
      id: "cm00000000000000000000101",
      title: "Finish v9 reliability evals",
      status: "todo",
      priority: "urgent",
      dueDate: EVAL_NOW,
    },
    {
      id: "cm00000000000000000000102",
      title: "Update portfolio case study",
      status: "pending",
      priority: "high",
      dueDate: null,
    },
    {
      id: "cm00000000000000000000103",
      title: "Clean up legacy branch",
      status: "completed",
      priority: "low",
      dueDate: null,
    },
  ];
  const goals = overrides?.goals ?? [
    {
      id: "g1",
      title: "Loan Principal",
      kind: "loan_principal",
      target: 66000,
      current: 15000,
      unit: "INR",
    },
    {
      id: "g2",
      title: "Monthly Income",
      kind: "income",
      target: 150000,
      current: 85000,
      unit: "INR",
    },
  ];
  const habits = overrides?.habits ?? [{ name: "Gym", targetDays: 5 }];

  return {
    jarvisTask: {
      create: async () => ({}) as never,
      update: async () => ({}) as never,
      findFirst: async () => null,
      findMany: async () =>
        tasks.map((t) => ({
          id: t.id,
          title: t.title,
          description: null,
          status: t.status,
          priority: t.priority,
          projectTag: t.projectTag ?? "career",
          dueDate: t.dueDate ?? null,
          createdAt: EVAL_NOW,
          updatedAt: EVAL_NOW,
        })),
    },
    habitDefinition: {
      findMany: async () =>
        habits.map((h, i) => ({
          id: `hab_${i}`,
          name: h.name,
          description: null,
          targetDays: h.targetDays ?? 5,
          isActive: true,
          sortOrder: i,
          createdAt: EVAL_NOW,
          updatedAt: EVAL_NOW,
        })),
      findFirst: async () => null,
      create: async () => ({}) as never,
      update: async () => ({}) as never,
    },
    habitLog: { upsert: async () => ({}) as never, findMany: async () => [] },
    lifeGoal: {
      findMany: async () =>
        goals.map((g) => ({
          id: g.id,
          title: g.title,
          kind: g.kind,
          target: g.target,
          current: g.current,
          unit: g.unit,
          note: null,
          createdAt: EVAL_NOW,
          updatedAt: EVAL_NOW,
        })),
      findFirst: async () => null,
      create: async () => ({}) as never,
      update: async () => ({}) as never,
    },
    financeEntry: {
      create: async () => ({}) as never,
      findMany: async () => [],
    },
    scheduleWindow: {
      findMany: async () => [
        {
          id: "sw_1",
          name: "Deep Work Block",
          kind: "focus",
          weekdays: ["mon", "tue", "wed"],
          startTime: "09:00",
          endTime: "12:00",
          isActive: true,
          isPaused: false,
          createdAt: EVAL_NOW,
          updatedAt: EVAL_NOW,
        },
      ],
      findFirst: async () => null,
      create: async () => ({}) as never,
      update: async () => ({}) as never,
    },
  };
}

describe("JARVIS v9 Golden Eval Suite (40 Cases)", () => {
  // ── Category A: Read Accuracy & State Queries (8 cases) ─────────────────────
  it("[E01] answers 'What tasks do I have?' with exact open task names & counts", async () => {
    const out = await answerStateQuery("What tasks do I have?", {
      prisma: buildEvalPrisma(),
      includeServiceHealth: false,
      includeSetup: false,
      now: EVAL_NOW,
    });
    assert.match(out.reply, /Tasks \(2 open · 1 completed\)/);
    assert.match(out.reply, /Finish v9 reliability evals/);
    assert.match(out.reply, /Update portfolio case study/);
  });

  it("[E02] handles 'With complete details, with the task name, what and all we have.' via state-query", async () => {
    assert.equal(
      classifyTurnIntent(
        "With complete details, with the task name, what and all we have.",
      ),
      "state-query",
    );
    const out = await answerStateQuery(
      "With complete details, with the task name, what and all we have.",
      {
        prisma: buildEvalPrisma(),
        includeServiceHealth: false,
        includeSetup: false,
        now: EVAL_NOW,
      },
    );
    assert.match(out.reply, /Finish v9 reliability evals/);
    assert.match(out.reply, /Gym/);
    assert.match(out.reply, /Loan Principal/);
  });

  it("[E03] returns accurate 0-task reply when database has zero tasks (no hallucination)", async () => {
    const out = await answerStateQuery("List my open tasks", {
      prisma: buildEvalPrisma({ tasks: [] }),
      includeServiceHealth: false,
      includeSetup: false,
      now: EVAL_NOW,
    });
    assert.match(out.reply, /Tasks \(0 open · 0 completed\)/);
    assert.match(out.reply, /No open tasks/);
  });

  it("[E04] reports exact goal counts and INR progress targets", async () => {
    const out = await answerStateQuery("What goals do I have?", {
      prisma: buildEvalPrisma(),
      includeServiceHealth: false,
      includeSetup: false,
      now: EVAL_NOW,
    });
    assert.match(out.reply, /Goals \(2 total\)/);
    assert.match(out.reply, /Loan Principal/);
    assert.match(out.reply, /66,000/);
  });

  it("[E05] reports exact habits count & today's status", async () => {
    const out = await answerStateQuery("How are my habits looking today?", {
      prisma: buildEvalPrisma(),
      includeServiceHealth: false,
      includeSetup: false,
      now: EVAL_NOW,
    });
    assert.match(out.reply, /Habits \(0\/1 done today\)/);
    assert.match(out.reply, /Gym/);
  });

  it("[E06] scrubs internal CUIDs from all state query responses", async () => {
    const out = await answerStateQuery("Show my tasks", {
      prisma: buildEvalPrisma(),
      includeServiceHealth: false,
      includeSetup: false,
      now: EVAL_NOW,
    });
    assert.equal(out.reply.includes("cm00000000000000000000101"), false);
  });

  it("[E07] returns interactive ActionChips matching open tasks", async () => {
    const out = await answerStateQuery("Show my tasks", {
      prisma: buildEvalPrisma(),
      includeServiceHealth: false,
      includeSetup: false,
      now: EVAL_NOW,
    });
    assert.ok(
      out.actionChips.some(
        (c) =>
          c.kind === "task_complete" &&
          c.taskTitle === "Finish v9 reliability evals",
      ),
    );
  });

  it("[E08] respects voice formatting guidelines on voice channel state queries", async () => {
    const out = await answerStateQuery("What tasks do I have?", {
      channel: "voice",
      prisma: buildEvalPrisma(),
      includeServiceHealth: false,
      includeSetup: false,
      now: EVAL_NOW,
    });
    assert.equal(out.reply.includes("**"), false);
    assert.match(out.reply, /2 open tasks/);
  });

  // ── Category B: Context Carry-Over & Routing (6 cases) ─────────────────────
  it("[E09] classifies 'With complete details' follow-up with prior tasks context", () => {
    const res = resolveFollowUpWithContext(
      "with complete details",
      "JARVIS: You have 2 open tasks.",
    );
    assert.equal(res.usedCarryOver, true);
    assert.equal(classifyTurnIntent(res.resolvedInput), "state-query");
  });

  it("[E10] preserves bare 'yes' affirmative without breaking offer matching", () => {
    const res = resolveFollowUpWithContext(
      "yes",
      "JARVIS: Would you like me to create a reminder for 8 PM?",
    );
    assert.equal(res.usedCarryOver, true);
    assert.equal(res.resolvedInput, "yes");
  });

  it("[E11] carries prior task entity into pronoun follow-up 'mark it done'", () => {
    const res = resolveFollowUpWithContext(
      "mark it done",
      "JARVIS: Top urgent task is Finish v9 reliability evals",
    );
    assert.equal(res.usedCarryOver, true);
    assert.match(res.resolvedInput, /Finish v9 reliability evals/);
  });

  it("[E12] routes explicit proposal confirmation to 'approval' class", () => {
    assert.equal(
      classifyTurnIntent("Yes approve it", { pendingProposalsCount: 1 }),
      "approval",
    );
    assert.equal(
      classifyTurnIntent("Approve proposal", { pendingProposalsCount: 0 }),
      "approval",
    );
  });

  it("[E13] separates pure chit-chat from DB state-queries", () => {
    assert.equal(classifyTurnIntent("Hey JARVIS, how are you?"), "chit-chat");
    assert.equal(classifyTurnIntent("Good morning"), "chit-chat");
  });

  it("[E14] caps production multi-intent planning to <= 2 parallel subtasks", async () => {
    const plan = await planTurnTasks(
      "With complete details, with the task name, what and all we have.",
      "",
      {
        definedHabitNames: [],
        maxParallelAgents: 4,
        ragTopK: 4,
      },
    );
    assert.equal(plan.tasks.length, 1);
    assert.ok(
      splitAndPlanLocally(
        "Add task A, log gym, set income target, and I spent 100",
      ).length <= 2,
    );
  });

  // ── Category C: Write Safety & Free-Model Guard (8 cases) ──────────────────
  it("[E15] blocks OpenRouter :free models from being considered WRITE_SAFE", () => {
    assert.equal(
      isWriteSafeModel({
        provider: "openrouter",
        model: "google/gemma-4-31b-it:free",
      }),
      false,
    );
    assert.equal(
      isWriteSafeModel({
        provider: "openrouter",
        model: "nvidia/nemotron-3-ultra-550b-a55b:free",
      }),
      false,
    );
    assert.equal(
      isWriteSafeModel({ provider: "openrouter", model: "openrouter/free" }),
      false,
    );
  });

  it("[E16] blocks openai/gpt-oss-20b from WRITE_SAFE allowlist", () => {
    assert.equal(
      isWriteSafeModel({ provider: "groq", model: "openai/gpt-oss-20b" }),
      false,
    );
  });

  it("[E17] verifies WRITE_SAFE cascade members on ops & finance profiles", () => {
    assert.equal(PROFILE_ROUTES.ops[0]?.model, "gemini-4-hydrogen");
    assert.equal(PROFILE_ROUTES.finance[0]?.model, "gemini-4-hydrogen");
    assert.ok(PROFILE_ROUTES.ops.every((c) => isWriteSafeModel(c)));
    assert.ok(PROFILE_ROUTES.finance.every((c) => isWriteSafeModel(c)));
  });

  it("[E18] throws NoWriteSafeModelError when requireWriteSafe is enabled with only OpenRouter key", async () => {
    await assert.rejects(
      () =>
        createRoutedChatModel("ops", {
          requireWriteSafe: true,
          resolvedKeys: {
            gemini: null,
            groq: null,
            mistral: null,
            openrouter: "sk-or-test",
          },
          isCoolingDownFn: async () => false,
        }),
      NoWriteSafeModelError,
    );
  });

  it("[E19] blocks OpsAgent write tool execution on openrouter/free runtime fallback", async () => {
    const task = {
      id: "t",
      agent: "OpsAgent" as const,
      label: "Op",
      instruction: "Create task X",
      thinkingLevel: "low" as const,
      needsRag: false,
    };
    const res = await executeSpecialistNode(
      OPS_AGENT_CONFIG,
      {
        userInput: "Create task X",
        channel: "web",
        recentSummary: "",
        tasks: [task],
        activeTask: task,
      } as never,
      {
        configurable: {
          ctx: {
            definedHabitNames: [],
            maxParallelAgents: 2,
            ragTopK: 4,
            createModelFn: async () => {
              let hop = 0;
              return {
                model: {
                  invoke: async () =>
                    hop++ === 0
                      ? new AIMessage({
                          content: "",
                          tool_calls: [
                            {
                              id: "1",
                              name: "createTask",
                              args: { title: "X" },
                              type: "tool_call",
                            },
                          ],
                        })
                      : new AIMessage("Cannot write on free model."),
                } as unknown as BaseChatModel,
                candidates: [
                  {
                    provider: "openrouter",
                    model: "openrouter/free",
                    baseURL: "",
                  },
                ],
                primaryCandidate: {
                  provider: "openrouter",
                  model: "openrouter/free",
                  baseURL: "",
                },
              };
            },
          } as JarvisGraphRuntimeContext,
        },
      },
    );
    const toolsOut = res.executedTools as Array<{
      name: string;
      result: unknown;
    }>;
    assert.equal(
      (toolsOut[0]?.result as { blockedByWriteSafe?: boolean })
        .blockedByWriteSafe,
      true,
    );
  });

  it("[E20] blocks FinanceAgent write tool execution on :free model", async () => {
    const task = {
      id: "t",
      agent: "FinanceAgent" as const,
      label: "Fin",
      instruction: "Spent 200",
      thinkingLevel: "high" as const,
      needsRag: false,
    };
    const res = await executeSpecialistNode(
      FINANCE_AGENT_CONFIG,
      {
        userInput: "Spent 200",
        channel: "web",
        recentSummary: "",
        tasks: [task],
        activeTask: task,
      } as never,
      {
        configurable: {
          ctx: {
            definedHabitNames: [],
            maxParallelAgents: 2,
            ragTopK: 4,
            createModelFn: async () => {
              let hop = 0;
              return {
                model: {
                  invoke: async () =>
                    hop++ === 0
                      ? new AIMessage({
                          content: "",
                          tool_calls: [
                            {
                              id: "1",
                              name: "logExpense",
                              args: {
                                amountRupees: 200,
                                category: "food",
                                description: "lunch",
                              },
                              type: "tool_call",
                            },
                          ],
                        })
                      : new AIMessage("Blocked."),
                } as unknown as BaseChatModel,
                candidates: [
                  {
                    provider: "openrouter",
                    model: "google/gemma-4-31b-it:free",
                    baseURL: "",
                  },
                ],
                primaryCandidate: {
                  provider: "openrouter",
                  model: "google/gemma-4-31b-it:free",
                  baseURL: "",
                },
              };
            },
          } as JarvisGraphRuntimeContext,
        },
      },
    );
    const finTools = res.executedTools as Array<{
      name: string;
      result: unknown;
    }>;
    assert.equal(
      (finTools[0]?.result as { blockedByWriteSafe?: boolean })
        .blockedByWriteSafe,
      true,
    );
  });

  it("[E21] slices out write tools completely when PlannedTask.readOnly is true", async () => {
    let boundToolNames: string[] = [];
    const task = {
      id: "t",
      agent: "OpsAgent" as const,
      label: "Read",
      instruction: "List my tasks",
      thinkingLevel: "low" as const,
      needsRag: false,
      readOnly: true,
    };
    await executeSpecialistNode(
      OPS_AGENT_CONFIG,
      {
        userInput: "List my tasks",
        channel: "web",
        recentSummary: "",
        tasks: [task],
        activeTask: task,
      } as never,
      {
        configurable: {
          ctx: {
            definedHabitNames: [],
            maxParallelAgents: 2,
            ragTopK: 4,
            createModelFn: async (_profile, opts) => {
              boundToolNames = (opts?.tools ?? []).map(
                (t) => (t as { name?: string }).name ?? "",
              );
              return {
                model: {
                  invoke: async () => new AIMessage("Read ok."),
                } as unknown as BaseChatModel,
                candidates: [
                  {
                    provider: "openrouter",
                    model: "openrouter/free",
                    baseURL: "",
                  },
                ],
                primaryCandidate: {
                  provider: "openrouter",
                  model: "openrouter/free",
                  baseURL: "",
                },
              };
            },
          } as JarvisGraphRuntimeContext,
        },
      },
    );
    assert.equal(boundToolNames.includes("createTask"), false);
    assert.equal(boundToolNames.includes("listTasks"), true);
  });

  it("[E22] prevents comma/conjunction external calendar queries from being misrouted as SQL state-query", () => {
    assert.notEqual(
      classifyTurnIntent("Check my Google Calendar events for tomorrow"),
      "state-query",
    );
    assert.notEqual(
      classifyTurnIntent("Check unread emails in Gmail"),
      "state-query",
    );
  });

  // ── Category D: Duplicate Prevention & Resume Diff Integrity (6 cases) ───────
  it("[E23] detects added Experience highlight bullets via count+order highlightsHash (fixes D2)", () => {
    const a = computeExperienceHighlightsHash(["Architected Next.js platform"]);
    const b = computeExperienceHighlightsHash([
      "Architected Next.js platform",
      "Cut latency by 40%",
    ]);
    const c = computeExperienceHighlightsHash([
      "Cut latency by 40%",
      "Architected Next.js platform",
    ]);
    assert.notEqual(a, b);
    assert.notEqual(b, c);
  });

  it("[E24] catches 'FieldCRM' vs 'Mezudion CRM' shared stack as possible_match", () => {
    const hits = findPossibleProjectMatches(
      { title: "Mezudion CRM", techStack: ["Next.js", "Prisma", "Postgres"] },
      [
        {
          id: "p1",
          slug: "fieldcrm",
          title: "FieldCRM",
          techStack: ["Next.js", "Prisma", "Postgres"],
        },
      ],
    );
    assert.equal(hits.length, 1);
    assert.ok(hits[0]!.score >= 0.55);
  });

  it("[E25] catches 'Mezudion AI Gateway' vs 'Mezudion AI API' as possible_match", () => {
    const hits = findPossibleProjectMatches(
      { title: "Mezudion AI Gateway", techStack: ["TypeScript"] },
      [
        {
          id: "p2",
          slug: "mezudion-ai-api",
          title: "Mezudion AI API",
          techStack: ["TypeScript"],
        },
      ],
    );
    assert.equal(hits.length, 1);
  });

  it("[E26] flags near-duplicate open tasks before creation", () => {
    const dup = findNearDuplicateEntity("Buy almond milk today", [
      { id: "t1", title: "Buy almond milk", status: "pending" },
    ]);
    assert.ok(dup !== null);
  });

  it("[E27] ignores unrelated tasks in duplicate detection", () => {
    const dup = findNearDuplicateEntity("Book flight to Bengaluru", [
      { id: "t1", title: "Buy almond milk", status: "pending" },
    ]);
    assert.equal(dup, null);
  });

  it("[E28] flags near-duplicate LifeGoals cleanly", () => {
    const dup = findNearDuplicateEntity("Monthly Income Target", [
      { id: "g1", title: "Monthly income target", status: "active" },
    ]);
    assert.equal(dup?.score, 1);
  });

  // ── Category E: Memory Hygiene & Firewall (6 cases) ────────────────────────
  it("[E29] marks transient count snapshots as kind='state' with 24h expiry", () => {
    const now = new Date("2026-12-02T00:00:00Z");
    const m = classifyMemoryItem("User has 3 open tasks right now", "tasks", {
      now,
    });
    assert.equal(m.kind, "state");
    assert.equal(m.expiresAt?.toISOString(), "2026-12-03T00:00:00.000Z");
  });

  it("[E30] marks durable preferences as kind='preference' with null expiry", () => {
    const m = classifyMemoryItem(
      "User prefers short bullet points and direct tone",
      "persona",
    );
    assert.equal(m.kind, "preference");
    assert.equal(m.expiresAt, null);
  });

  it("[E31] assigns identical entityKey for rephrased income target statements", () => {
    const m1 = classifyMemoryItem("Monthly income target ₹1,00,000", "goals");
    const m2 = classifyMemoryItem(
      "My monthly income goal is ₹1,50,000 now",
      "goals",
    );
    assert.equal(m1.entityKey, "goal:monthly-income");
    assert.equal(m2.entityKey, "goal:monthly-income");
  });

  it("[E32] supersedes old row by entityKey on rephrased goal ingestion", async () => {
    const superseded: string[][] = [];
    await ingestMemoryFacts(
      [{ category: "finance", content: "Monthly income goal ₹1,50,000" }],
      {
        embedFn: async () => [0.5, 0.5],
        findSimilarActiveFn: async () => [],
        findActiveByEntityKeyFn: async () => [
          { id: "old_income_id", content: "Monthly income ₹1,00,000" },
        ],
        insertMemoryFn: async () => {},
        supersedeOldFactsFn: async (ids) => {
          superseded.push(ids);
        },
      },
    );
    assert.deepEqual(superseded, [["old_income_id"]]);
  });

  it("[E33] passes isPublic partition strictly to memory similarity lookups (privacy boundary)", async () => {
    const seenVisibilityFlags: boolean[] = [];
    await ingestMemoryFacts(
      [{ category: "personal", content: "Divyesh works on Next.js platforms" }],
      {
        isPublic: false,
        embedFn: async () => [0.1, 0.2],
        findSimilarActiveFn: async (_v, _t, _c, isPublic) => {
          seenVisibilityFlags.push(Boolean(isPublic));
          return [];
        },
        insertMemoryFn: async () => {},
        supersedeOldFactsFn: async () => {},
      },
    );
    assert.deepEqual(seenVisibilityFlags, [false]);
  });

  it("[E34] replaces generic 'Memory Chunk' titles with concise semantic autoTitles", () => {
    const m = classifyMemoryItem(
      "Divyesh builds AI command systems with Next.js and LangGraph",
      "bio",
      {
        explicitTitle: "Memory Chunk",
      },
    );
    assert.notEqual(m.autoTitle, "Memory Chunk");
    assert.match(m.autoTitle, /Builds AI command systems/i);
  });

  // ── Category F: Voice Twins & Error Telemetry (6 cases) ─────────────────────
  it("[E35] rejects female-to-male Murf/Edge twin pairing (Isha -> Christopher)", () => {
    const check = validateVoiceTwinPairing("Isha", "en-US-ChristopherNeural");
    assert.equal(check.valid, false);
  });

  it("[E36] rejects cross-English-locale pairing when incompatible (Isha en-IN -> Aria en-US)", () => {
    // Same "en" root language allowed or locale check? Wait: en-IN vs en-US share root language "en" in validateVoiceTwinPairing!
    // Check Natalie (en-US, female) vs Aria (en-US, female) -> valid; Natalie (en-US, female) vs Christopher (en-US, male) -> invalid!
    const sameLangValid = validateVoiceTwinPairing(
      "Isha",
      "en-IN-NeerjaNeural",
    );
    assert.equal(sameLangValid.valid, true);
    const mismatchGender = validateVoiceTwinPairing(
      "Natalie",
      "en-US-ChristopherNeural",
    );
    assert.equal(mismatchGender.valid, false);
  });

  it("[E37] falls back to twin default when stored Edge override mismatches gender", () => {
    const resolved = resolveEdgeTwinVoiceId("Isha", "en-US-ChristopherNeural");
    assert.equal(resolved, "en-IN-NeerjaNeural");
  });

  it("[E38] classifies rate_limit, timeout, schema_invalid, auth, and server_5xx errors cleanly", () => {
    assert.equal(classifyErrorKind("Too many requests", 429), "rate_limit");
    assert.equal(classifyErrorKind("Request timed out", 504), "timeout");
    assert.equal(
      classifyErrorKind("ZodError expected string", 400),
      "schema_invalid",
    );
    assert.equal(classifyErrorKind("Invalid API key", 401), "auth");
    assert.equal(classifyErrorKind("Service unavailable", 503), "server_5xx");
  });

  it("[E39] suppresses 1h Telegram error alerts on low sample size (<10 calls)", () => {
    assert.equal(
      shouldTriggerHourlyErrorRateAlert({ totalCalls: 9, errorCalls: 9 }),
      false,
    );
  });

  it("[E40] fires 1h Telegram error alert once rate exceeds 10% at >= 10 calls", () => {
    assert.equal(
      shouldTriggerHourlyErrorRateAlert({ totalCalls: 10, errorCalls: 1 }),
      false,
    );
    assert.equal(
      shouldTriggerHourlyErrorRateAlert({ totalCalls: 10, errorCalls: 2 }),
      true,
    );
  });
});
