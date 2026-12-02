/**
 * @file jarvis-v9-phase0.test.ts
 * @description Phase 0 unit tests covering WRITE_SAFE routing & tool blocking,
 *              0-token intent classification & context carry-over, deterministic
 *              StateQueryService, MemoryKind/entityKey hygiene, ordered resume hashes,
 *              duplicate detection, VoiceTwin gender/locale validation, and telemetry errors.
 *
 * @author Divyesh
 * @created 2026-12-02
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { AIMessage } from "@langchain/core/messages";
import type { BaseChatModel } from "@langchain/core/language_models/chat_models";
import {
  computeExperienceExternalKey,
  computeExperienceHighlightsHash,
  computeProjectContentHash,
  computeProjectExternalKey,
  findNearDuplicateEntity,
  findPossibleProjectMatches,
} from "../src/server/jarvis/content-integrity";
import { executeSpecialistNode } from "../src/server/jarvis/graph/agents/shared";
import { OPS_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/ops-agent";
import {
  classifyTurnIntent,
  planTurnTasks,
  resolveFollowUpWithContext,
  splitAndPlanLocally,
} from "../src/server/jarvis/graph/planner";
import type { JarvisGraphRuntimeContext } from "../src/server/jarvis/graph/state";
import { isWriteToolName } from "../src/server/jarvis/graph/tool-slice";
import { classifyMemoryItem } from "../src/server/jarvis/rag/memory-hygiene";
import { ingestMemoryFacts } from "../src/server/jarvis/rag/ingest-memory";
import {
  createRoutedChatModel,
  isReadOnlyFreeModel,
  isWriteSafeModel,
  NoWriteSafeModelError,
  PROFILE_ROUTES,
  WRITE_SAFE_MODELS,
} from "../src/server/jarvis/router/model-factory";
import {
  answerStateQuery,
  getStateSummary,
  type StateQueryClient,
} from "../src/server/jarvis/state-query-service";
import { aggregateUsageErrors } from "../src/server/jarvis/usage-aggregate";
import {
  classifyErrorKind,
  shouldTriggerHourlyErrorRateAlert,
} from "../src/server/jarvis/usage-log";
import {
  validateVoiceTwinPairing,
  VOICE_TWIN_CATALOG,
} from "../src/server/jarvis/voice/voice-twins";

describe("JARVIS v9 Phase 0 — WRITE_SAFE Policy & Free-Model Guard", () => {
  it("keeps WRITE_SAFE_MODELS restricted and keeps OpenRouter :free out of ops & finance cascades", () => {
    assert.deepEqual(
      [...WRITE_SAFE_MODELS],
      ["gemini-4-hydrogen", "openai/gpt-oss-120b", "mistral-small-2603"],
    );

    assert.equal(
      isWriteSafeModel({ provider: "gemini", model: "gemini-4-hydrogen" }),
      true,
    );
    assert.equal(
      isWriteSafeModel({ provider: "groq", model: "openai/gpt-oss-120b" }),
      true,
    );
    assert.equal(
      isWriteSafeModel({ provider: "mistral", model: "mistral-small-2603" }),
      true,
    );
    assert.equal(
      isWriteSafeModel({ provider: "groq", model: "openai/gpt-oss-20b" }),
      false,
    );
    assert.equal(
      isWriteSafeModel({ provider: "openrouter", model: "openrouter/free" }),
      false,
    );
    assert.equal(
      isWriteSafeModel({
        provider: "openrouter",
        model: "google/gemma-4-31b-it:free",
      }),
      false,
    );
    assert.equal(
      isReadOnlyFreeModel({
        provider: "openrouter",
        model: "google/gemma-4-31b-it:free",
      }),
      true,
    );

    for (const c of [...PROFILE_ROUTES.ops, ...PROFILE_ROUTES.finance]) {
      assert.equal(
        isWriteSafeModel(c),
        true,
        `Expected WRITE_SAFE model on ops/finance, got ${c.provider}:${c.model}`,
      );
    }
  });

  it("throws NoWriteSafeModelError when requireWriteSafe is true and all write-safe keys are missing/cooling", async () => {
    await assert.rejects(
      () =>
        createRoutedChatModel("ops", {
          requireWriteSafe: true,
          resolvedKeys: {
            gemini: null,
            groq: null,
            mistral: null,
            openrouter: "sk-or-only-free-key",
          },
          isCoolingDownFn: async () => false,
        }),
      (err: unknown) =>
        err instanceof NoWriteSafeModelError &&
        err.code === "NO_WRITE_SAFE_MODEL",
    );
  });

  it("blocks runtime write-tool invocation when an OpenRouter :free model tries calling createTask", async () => {
    let createdCount = 0;
    const mockPrisma = {
      jarvisTask: {
        create: async () => {
          createdCount++;
          return {} as never;
        },
        findMany: async () => [],
      },
      habitDefinition: { findMany: async () => [] },
      habitLog: { findMany: async () => [] },
      lifeGoal: { findMany: async () => [] },
      scheduleWindow: { findMany: async () => [] },
      jarvisProposal: {
        create: async () => ({}) as never,
        findMany: async () => [],
      },
    };

    const res = await executeSpecialistNode(
      OPS_AGENT_CONFIG,
      {
        userInput: "Create task test",
        channel: "web",
        recentSummary: "",
        tasks: [
          {
            id: "t1",
            agent: "OpsAgent",
            label: "Task",
            instruction: "Create task test",
            thinkingLevel: "low",
            needsRag: false,
          },
        ],
        activeTask: {
          id: "t1",
          agent: "OpsAgent",
          label: "Task",
          instruction: "Create task test",
          thinkingLevel: "low",
          needsRag: false,
        },
      } as never,
      {
        configurable: {
          ctx: {
            prisma: mockPrisma as never,
            definedHabitNames: [],
            maxParallelAgents: 2,
            ragTopK: 4,
            createModelFn: async () => {
              let calls = 0;
              const fakeModel = {
                invoke: async () => {
                  calls++;
                  if (calls === 1) {
                    return new AIMessage({
                      content: "",
                      tool_calls: [
                        {
                          id: "tc_1",
                          name: "createTask",
                          args: { title: "Should fail" },
                          type: "tool_call",
                        },
                      ],
                    });
                  }
                  return new AIMessage("Blocked write.");
                },
              } as unknown as BaseChatModel;
              return {
                model: fakeModel as never,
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

    const toolsOut = res.executedTools as Array<{
      name: string;
      result: unknown;
    }>;
    assert.equal(createdCount, 0);
    assert.equal(toolsOut[0]?.name, "createTask");
    assert.equal(
      (toolsOut[0]?.result as { blockedByWriteSafe?: boolean })
        .blockedByWriteSafe,
      true,
    );
    assert.equal(isWriteToolName("createTask"), true);
    assert.equal(isWriteToolName("listTasks"), false);
  });
});

describe("JARVIS v9 Phase 0 — Deterministic Router, Context Carry-Over & StateQueryService", () => {
  it("classifies conversational state queries cleanly and never fans out planner agents", async () => {
    const q =
      "With complete details, with the task name, what and all we have.";
    assert.equal(classifyTurnIntent(q, { channel: "web" }), "state-query");

    const planned = await planTurnTasks(q, "", {
      definedHabitNames: ["Gym"],
      maxParallelAgents: 4,
      ragTopK: 4,
    });
    assert.equal(planned.entry, "state_query");
    assert.equal(planned.tasks.length, 1);
    assert.equal(planned.tasks[0]?.readOnly, true);
  });

  it("caps production planner fan-out cleanly to <= 2 parallel agents", () => {
    const multi = splitAndPlanLocally(
      "Log gym and create task buy milk and I spent 300 on food and research Next.js 16",
    );
    assert.ok(multi.length <= 2);
  });

  it("preserves prior topic for 'with complete details' and pronoun follow-ups", () => {
    const detail = resolveFollowUpWithContext(
      "with complete details",
      "JARVIS: You have 2 open tasks right now.",
    );
    assert.equal(detail.usedCarryOver, true);
    assert.match(detail.resolvedInput, /tasks/i);

    const pronoun = resolveFollowUpWithContext(
      "mark it done",
      "JARVIS: Open task: Finish API spec",
    );
    assert.equal(pronoun.usedCarryOver, true);
    assert.match(pronoun.resolvedInput, /Finish API spec/);
  });

  it("computes identical SQL counts across tasks (including todo/in_progress/pending) in StateQueryService", async () => {
    const now = new Date("2026-12-02T09:00:00+05:30");
    const fakeClient: StateQueryClient = {
      jarvisTask: {
        create: async () => ({}) as never,
        update: async () => ({}) as never,
        findFirst: async () => null,
        findMany: async () => [
          {
            id: "cm00000000000000000000001",
            title: "Ship Phase 0 fixes",
            description: null,
            status: "todo",
            priority: "urgent",
            projectTag: "career",
            dueDate: new Date("2026-12-02T18:00:00+05:30"),
            createdAt: now,
            updatedAt: now,
          },
          {
            id: "cm00000000000000000000002",
            title: "Prepare portfolio case study",
            description: null,
            status: "pending",
            priority: "high",
            projectTag: "personal",
            dueDate: null,
            createdAt: now,
            updatedAt: now,
          },
          {
            id: "cm00000000000000000000003",
            title: "Old finished task",
            description: null,
            status: "completed",
            priority: "low",
            projectTag: "personal",
            dueDate: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
      },
      habitDefinition: {
        findMany: async () => [
          {
            id: "h1",
            name: "Gym",
            description: null,
            targetDays: 5,
            isActive: true,
            sortOrder: 0,
            createdAt: now,
            updatedAt: now,
          },
        ],
        findFirst: async () => null,
        create: async () => ({}) as never,
        update: async () => ({}) as never,
      },
      habitLog: {
        upsert: async () => ({}) as never,
        findMany: async () => [],
      },
      lifeGoal: {
        findMany: async () => [
          {
            id: "g1",
            title: "Loan Principal",
            kind: "loan_principal",
            target: 66000,
            current: 0,
            unit: "INR",
            note: null,
            createdAt: now,
            updatedAt: now,
          },
        ],
        findFirst: async () => null,
        create: async () => ({}) as never,
        update: async () => ({}) as never,
      },
      financeEntry: {
        create: async () => ({}) as never,
        findMany: async () => [],
      },
      scheduleWindow: {
        findMany: async () => [],
        findFirst: async () => null,
        create: async () => ({}) as never,
        update: async () => ({}) as never,
      },
    };

    const summary = await getStateSummary({
      prisma: fakeClient,
      includeServiceHealth: false,
      includeSetup: false,
      now,
    });
    assert.equal(summary.tasks.openCount, 2);
    assert.equal(summary.tasks.completedCount, 1);
    assert.equal(summary.habits.total, 1);
    assert.equal(summary.goals.total, 1);

    const ans = await answerStateQuery(
      "With complete details, with the task name, what and all we have.",
      {
        prisma: fakeClient,
        includeServiceHealth: false,
        includeSetup: false,
        now,
      },
    );
    assert.match(ans.reply, /Tasks \(2 open · 1 completed\)/);
    assert.match(ans.reply, /Ship Phase 0 fixes/);
    assert.match(ans.reply, /Prepare portfolio case study/);
    assert.match(ans.reply, /Gym/);
    assert.ok(!ans.reply.includes("cm00000000000000000000001"));
    assert.ok(ans.actionChips.some((c) => c.kind === "task_complete"));
  });
});

describe("JARVIS v9 Phase 0 — Memory Hygiene, Content Integrity, Voice Twins & Telemetry", () => {
  it("classifies ephemeral state vs durable goals/facts and drops state on default chat ingestion", async () => {
    const stateMeta = classifyMemoryItem(
      "Currently 0 of 4 habits completed today",
      "habits",
    );
    assert.equal(stateMeta.kind, "state");
    assert.ok(stateMeta.expiresAt instanceof Date);

    const goalMeta = classifyMemoryItem(
      "Achieve billionaire status by 2030",
      "goals",
    );
    assert.equal(goalMeta.kind, "goal");
    assert.equal(goalMeta.entityKey, "goal:wealth-2030");
    assert.equal(goalMeta.expiresAt, null);
    assert.ok(
      goalMeta.autoTitle.length > 0 && goalMeta.autoTitle !== "Memory Chunk",
    );

    const inserted: string[] = [];
    await ingestMemoryFacts(
      [
        { category: "habit", content: "0 pending tasks remaining right now" },
        { category: "finance", content: "Monthly income target ₹1,50,000" },
      ],
      {
        embedFn: async () => [0.1, 0.2, 0.3],
        findSimilarActiveFn: async () => [],
        insertMemoryFn: async (input) => {
          inserted.push(input.content);
        },
        supersedeOldFactsFn: async () => {},
      },
    );
    assert.deepEqual(inserted, ["Monthly income target ₹1,50,000"]);
  });

  it("detects added/removed experience bullets in ordered highlightsHash and flags near-duplicate projects", () => {
    const h1 = computeExperienceHighlightsHash(["Built API", "Led team"]);
    const h2 = computeExperienceHighlightsHash([
      "Built API",
      "Led team",
      "Scaled Redis",
    ]);
    assert.notEqual(h1, h2);

    assert.equal(
      computeProjectExternalKey("Mezudion AI API"),
      "proj:mezudion-ai-api",
    );
    assert.ok(
      computeExperienceExternalKey("Proinfra", "Founder").startsWith(
        "exp:proinfra--founder",
      ),
    );

    const projHash1 = computeProjectContentHash({
      title: "FieldCRM",
      summary: "Ops CRM",
      techStack: ["Next.js", "Postgres"],
    });
    const projHash2 = computeProjectContentHash({
      title: "FieldCRM",
      summary: "Ops CRM",
      techStack: ["Postgres", "Next.js"],
    });
    assert.equal(projHash1, projHash2);

    const matches = findPossibleProjectMatches(
      { title: "Mezudion CRM", techStack: ["Next.js", "PostgreSQL"] },
      [
        {
          id: "p1",
          slug: "fieldcrm",
          title: "FieldCRM",
          techStack: ["Next.js", "PostgreSQL"],
        },
      ],
    );
    assert.equal(matches.length, 1);

    const dup = findNearDuplicateEntity("Ship portfolio v9 improvements", [
      { id: "t1", title: "Ship portfolio v9 improvements", status: "todo" },
    ]);
    assert.equal(dup?.score, 1);
  });

  it("validates Murf <-> Edge VoiceTwin gender and locale compatibility", () => {
    assert.ok(VOICE_TWIN_CATALOG.some((t) => t.murfVoiceId === "Isha"));
    const invalidGender = validateVoiceTwinPairing(
      "Isha",
      "en-US-ChristopherNeural",
    );
    assert.equal(invalidGender.valid, false);
    assert.match(invalidGender.reason ?? "", /Gender mismatch/i);

    const invalidLocale = validateVoiceTwinPairing("Isha", "en-GB-LibbyNeural");
    assert.equal(invalidLocale.valid, false);
    assert.match(invalidLocale.reason ?? "", /Locale mismatch/i);

    const valid = validateVoiceTwinPairing("Isha", "en-IN-NeerjaNeural");
    assert.equal(valid.valid, true);
  });

  it("classifies errorKind deterministically and triggers 1h alert only above 10% error rate", () => {
    assert.equal(
      classifyErrorKind("HTTP 429 rate limit exceeded", 429),
      "rate_limit",
    );
    assert.equal(classifyErrorKind("AbortError timed out", 504), "timeout");
    assert.equal(
      classifyErrorKind("ZodError invalid json", 422),
      "schema_invalid",
    );
    assert.equal(classifyErrorKind("HTTP 401 unauthorized", 401), "auth");
    assert.equal(classifyErrorKind("Internal failure", 503), "server_5xx");

    assert.equal(
      shouldTriggerHourlyErrorRateAlert({ totalCalls: 5, errorCalls: 4 }),
      false,
    );
    assert.equal(
      shouldTriggerHourlyErrorRateAlert({ totalCalls: 20, errorCalls: 2 }),
      false,
    );
    assert.equal(
      shouldTriggerHourlyErrorRateAlert({ totalCalls: 20, errorCalls: 3 }),
      true,
    );

    const agg = aggregateUsageErrors(
      [
        {
          id: "u1",
          provider: "openrouter",
          model: "openrouter/free",
          tier: "fast",
          operation: "completion",
          surface: "chat",
          backend: "provider",
          statusCode: 429,
          errorKind: "rate_limit",
          errorMessage: "429",
          promptTokens: 0,
          completionTokens: 0,
          totalTokens: 0,
          latencyMs: 120,
          createdAt: new Date(),
        },
      ],
      "today",
    );
    assert.equal(agg.totalErrors, 1);
    assert.equal(agg.byProviderAndKind[0]?.errorKind, "rate_limit");
  });
});
