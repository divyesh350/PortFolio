/**
 * @file jarvis-v6-m3.test.ts
 * @description Milestone 3 unit tests for Project JARVIS v6 Living Self-Training Vault:
 *              - Master Dossier compilation (5 sections, gemini-4-hydrogen XHIGH, redactSecrets)
 *              - ChatML SFT & DPO JSONL schema validity, negative feedback rewrites, 2/PersonaRule pairs
 *              - Financial rupee/paise/salary/loan sanitizer for safe external export
 *              - Singapore Redis dossier hot cache (jarvis:hot:dossier:v1, 1800s TTL, DB fallback)
 *              - Live LLM prefix injection (StrategyAgent, BrainAgent, Interview, Job Scout; excluded from VoiceAgent & OpsAgent)
 *              - On-demand `readSelfDossier` tool wiring on BrainAgent, OpsAgent, and FinanceAgent
 *
 * @dependencies
 * - node:test & node:assert/strict
 * - src/server/jarvis/rag/dossier-cache.ts
 * - src/server/jarvis/rag/training-compiler.ts
 * - src/server/jarvis/graph/agents/{strategy,brain,voice,ops,finance}-agent.ts
 * - src/server/jarvis/voice/interview-service.ts
 * - src/server/jarvis/jobs/job-scout.ts
 * - src/server/jarvis/tool-orchestrator.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import assert from "node:assert/strict";
import test from "node:test";
import { AIMessage, type BaseMessage } from "@langchain/core/messages";
import {
  BRAIN_AGENT_CONFIG,
  runBrainAgentNode,
} from "../src/server/jarvis/graph/agents/brain-agent";
import { FINANCE_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/finance-agent";
import {
  OPS_AGENT_CONFIG,
  runOpsAgentNode,
} from "../src/server/jarvis/graph/agents/ops-agent";
import { runStrategyAgentNode } from "../src/server/jarvis/graph/agents/strategy-agent";
import { runVoiceAgentNode } from "../src/server/jarvis/graph/agents/voice-agent";
import type {
  JarvisGraphRuntimeContext,
  JarvisGraphStateType,
} from "../src/server/jarvis/graph/state";
import {
  buildJobScoutScoringPrompt,
  scrapeScoreAndQueueCandidate,
} from "../src/server/jarvis/jobs/job-scout";
import {
  formatCompiledDossierPromptBlock,
  getCachedMasterDossier,
  JARVIS_HOT_DOSSIER_KEY,
  JARVIS_HOT_DOSSIER_TTL_SECONDS,
  sanitizeDossierForExternalExport,
  setCachedMasterDossier,
  type DossierCacheRedisClient,
} from "../src/server/jarvis/rag/dossier-cache";
import {
  compileMasterDossierMarkdown,
  compileSftAndDpoDatasets,
  DOSSIER_SECTION_HEADINGS,
  type ChatMlSftRecord,
  type DpoPairRecord,
  type TrainingSourcesPayload,
} from "../src/server/jarvis/rag/training-compiler";
import { dispatchTool } from "../src/server/jarvis/tool-orchestrator";
import { buildCommuteInterviewSystemPrompt } from "../src/server/jarvis/voice/interview-service";

function createSampleSources(): TrainingSourcesPayload {
  return {
    nextVersion: 3,
    paused: false,
    persona: {
      version: 2,
      changeSummary: "Direct senior operator style",
      systemPrompt:
        "You are JARVIS. Secret token leak check: sk-proj-supersecretkey1234567890",
    },
    personaRules: [
      {
        id: "rule_1",
        scope: "finance",
        ruleText: "Always format currency in Indian numbering style.",
      },
      {
        id: "rule_2",
        scope: "career",
        ruleText: "Emphasize Next.js 16, LangGraph, and pgvector reliability.",
      },
    ],
    resume: {
      version: 5,
      fileName: "Divyesh-Bakaraniya-Resume.pdf",
      summaryText:
        "Senior Full-Stack & AI Engineer shipping TypeScript, Next.js, LangGraph, Neon Postgres.",
      parsedHighlights: '{"skills":["Next.js","TypeScript","LangGraph"]}',
    },
    memoriesByCategory: {
      career: [
        {
          id: "m1",
          category: "career",
          title: "Portfolio v6",
          content: "Shipped B2 storage and Inngest single-deploy pipelines.",
          isPublic: true,
        },
      ],
      venture: [
        {
          id: "m2",
          category: "venture",
          title: "Mezudion",
          content: "Building multi-agent AI tooling.",
          isPublic: false,
        },
      ],
      habit: [],
      finance: [],
      personal: [],
    },
    feedbackSamples: [
      {
        feedbackId: "fb_pos",
        messageId: "msg_pos",
        agentName: "StrategyAgent",
        rating: 1,
        correction: null,
        userPrompt: "Summarize my stack strengths for staff roles.",
        assistantReply:
          "Focus on your production LangGraph orchestrator + Neon pgvector + Groq LPU stack.",
      },
      {
        feedbackId: "fb_neg",
        messageId: "msg_neg",
        agentName: "BrainAgent",
        rating: -1,
        correction: "Keep bullets under 3 lines and include concrete metrics.",
        userPrompt: "How should I pitch my AI architecture?",
        assistantReply:
          "Long rambling paragraph with bearer token gsk_AbCdEf1234567890GhIjKlMnOpQr.",
      },
    ],
  };
}

function makeFakeState(userInput: string): JarvisGraphStateType {
  return {
    userInput,
    channel: "web",
    recentSummary: "Prior turn discussed v6 milestones.",
    preRoutedEntry: "planner",
    tasks: [
      {
        id: "t1",
        agent: "StrategyAgent",
        label: "Test task",
        instruction: userInput,
        thinkingLevel: "low",
        needsRag: false,
      },
    ],
    activeTask: {
      id: "t1",
      agent: "StrategyAgent",
      label: "Test task",
      instruction: userInput,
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
  };
}

test("compileMasterDossierMarkdown produces 5 sections via gemini-4-hydrogen XHIGH and scrubs secrets", async () => {
  let capturedUrl = "";
  let capturedBody: Record<string, unknown> = {};

  const compiled = await compileMasterDossierMarkdown(createSampleSources(), {
    geminiKeyOverride: "AIzaSyFakeTestKeyForUnitTestsOnly",
    fetchImpl: async (input, init) => {
      capturedUrl = String(input);
      capturedBody = JSON.parse(String(init?.body ?? "{}"));
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: [
                      "# Identity & Operating Rules",
                      "Divyesh operator rules (leaked key sk-abc123def456ghi789jkl012).",
                      "# Career, Stack & Verified Metrics",
                      "Next.js, LangGraph, Neon Postgres pgvector.",
                      "# Active Projects & Ventures",
                      "Mezudion + JARVIS v6.",
                      "# Habits, Routines & Guardrails",
                      "Daily IST discipline; pg url postgresql://admin:mysecretpass@db.neon.tech/neondb.",
                      "# Learned Do's and Don'ts",
                      "Keep answers structured.",
                    ].join("\n"),
                  },
                ],
              },
            },
          ],
          usageMetadata: {
            promptTokenCount: 200,
            candidatesTokenCount: 400,
            totalTokenCount: 600,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  assert.match(capturedUrl, /gemini-4-hydrogen:generateContent/);
  const genCfg = capturedBody.generationConfig as {
    thinkingConfig?: { thinkingLevel?: string };
  };
  assert.equal(genCfg.thinkingConfig?.thinkingLevel, "XHIGH");

  for (const heading of DOSSIER_SECTION_HEADINGS) {
    assert.ok(compiled.dossierMarkdown.includes(heading), `Missing ${heading}`);
  }
  assert.equal(
    compiled.dossierMarkdown.includes("sk-abc123def456ghi789jkl012"),
    false,
  );
  assert.equal(compiled.dossierMarkdown.includes("mysecretpass"), false);
  assert.ok(compiled.dossierTokenCount > 10);
});

test("compileSftAndDpoDatasets validates ChatML SFT JSONL, DPO JSONL, 2/PersonaRule & secret redaction", async () => {
  const sources = createSampleSources();
  const dossier =
    "# Identity & Operating Rules\nDivyesh Bakaraniya.\n# Career, Stack & Verified Metrics\nNext.js 16 + LangGraph.";

  let rewriteCalls = 0;
  let capturedThinkingLevel = "";

  const out = await compileSftAndDpoDatasets(sources, dossier, {
    geminiKeyOverride: "AIzaSyFakeTestKeyForUnitTestsOnly",
    fetchImpl: async (_input, init) => {
      rewriteCalls += 1;
      const body = JSON.parse(String(init?.body ?? "{}"));
      capturedThinkingLevel =
        body.generationConfig?.thinkingConfig?.thinkingLevel ?? "";
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: "- Built Next.js 16 + LangGraph orchestrator (<1.1s voice, 50k Inngest steps).\n- Leaked token check: Authorization: Bearer eyJhbGciOiJIUzI1NiJ9.payload.sig",
                  },
                ],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    },
  });

  assert.equal(rewriteCalls, 1);
  assert.equal(capturedThinkingLevel, "MEDIUM");

  // 1 positive + 1 rewritten negative + 2 * 2 PersonaRules = 6 SFT rows
  assert.equal(out.sftExampleCount, 6);
  // 1 negative + correction pair = 1 DPO pair
  assert.equal(out.dpoPairCount, 1);

  const sftLines = out.sftJsonl.split("\n").filter(Boolean);
  assert.equal(sftLines.length, 6);
  for (const line of sftLines) {
    const parsed = JSON.parse(line) as ChatMlSftRecord;
    assert.equal(parsed.messages.length, 3);
    assert.deepEqual(
      parsed.messages.map((m) => m.role),
      ["system", "user", "assistant"],
    );
  }

  const dpoLines = out.dpoJsonl.split("\n").filter(Boolean);
  assert.equal(dpoLines.length, 1);
  const dpo = JSON.parse(dpoLines[0]!) as DpoPairRecord;
  assert.equal(dpo.prompt, "How should I pitch my AI architecture?");
  assert.ok(dpo.chosen.includes("LangGraph orchestrator"));
  assert.equal(dpo.chosen.includes("eyJhbGciOiJIUzI1NiJ9"), false);
  assert.equal(dpo.rejected.includes("gsk_AbCdEf1234567890"), false);
  assert.equal(out.sftJsonl.includes("sk-proj-supersecretkey"), false);
  assert.equal(out.sftJsonl.includes("gsk_AbCdEf1234567890"), false);
});

test("sanitizeDossierForExternalExport strips raw rupee/paise/salary/loan figures while preserving technical numbers", () => {
  const raw = [
    "# Career, Stack & Verified Metrics",
    "Handled 50,000 Inngest steps, 250 MB serverless bundle limit, Next.js 16.",
    "Current CTC: INR 24 LPA; target compensation of ₹32,50,000; bonus Rs. 1,50,000.",
    "Education loan principal is 125000000 paise (₹12.5 Lakh), remaining balance of 450000, monthly spend: 35000.",
  ].join("\n");

  const sanitized = sanitizeDossierForExternalExport(raw);
  assert.ok(sanitized.includes("50,000 Inngest steps"));
  assert.ok(sanitized.includes("250 MB"));
  assert.ok(sanitized.includes("Next.js 16"));

  assert.equal(sanitized.includes("24 LPA"), false);
  assert.equal(sanitized.includes("32,50,000"), false);
  assert.equal(sanitized.includes("1,50,000"), false);
  assert.equal(sanitized.includes("125000000 paise"), false);
  assert.equal(sanitized.includes("12.5 Lakh"), false);
  assert.equal(sanitized.includes("450000"), false);
  assert.equal(sanitized.includes("35000"), false);
  assert.ok(sanitized.includes("[REDACTED_"));
});

test("dossier-cache reads Redis jarvis:hot:dossier:v1, falls back to Neon DB, and backfills 1800s TTL", async () => {
  const store: Record<string, string> = {};
  const setCalls: Array<{ key: string; ttl: number }> = [];
  const redis: DossierCacheRedisClient = {
    async get<TData = unknown>(key: string): Promise<TData | null> {
      return (store[key] ?? null) as TData | null;
    },
    async set(key: string, value: unknown, opts?: { ex: number }) {
      store[key] = String(value);
      setCalls.push({ key, ttl: opts?.ex ?? 0 });
      return "OK";
    },
    async del(...keys: string[]) {
      for (const k of keys) delete store[k];
      return 1;
    },
  };

  let dbReads = 0;
  const fromMiss = await getCachedMasterDossier({
    redis,
    loadFromDbFn: async () => {
      dbReads += 1;
      return "# Identity & Operating Rules\nFrom DB snapshot.";
    },
  });

  assert.equal(dbReads, 1);
  assert.ok(fromMiss?.includes("From DB snapshot."));
  assert.equal(setCalls.length, 1);
  assert.equal(setCalls[0]?.key, JARVIS_HOT_DOSSIER_KEY);
  assert.equal(setCalls[0]?.ttl, JARVIS_HOT_DOSSIER_TTL_SECONDS);

  const fromHit = await getCachedMasterDossier({
    redis,
    loadFromDbFn: async () => {
      dbReads += 1;
      return "Should not hit DB";
    },
  });
  assert.equal(dbReads, 1);
  assert.ok(fromHit?.includes("From DB snapshot."));

  await setCachedMasterDossier("# Identity & Operating Rules\nFresh v4", {
    redis,
  });
  assert.ok(store[JARVIS_HOT_DOSSIER_KEY]?.includes("Fresh v4"));
});

test("live LLM integration injects [COMPILED MASTER DOSSIER] into Strategy/Brain/Interview/Scout only (not Voice/Ops) and wires readSelfDossier tool", async () => {
  const dossier = [
    "# Identity & Operating Rules",
    "Always verify invariants.",
    "# Career, Stack & Verified Metrics",
    "Built JARVIS v6 Backblaze B2 & Inngest.",
  ].join("\n");

  const capturedPrompts: Record<string, string> = {};
  const makeRuntime = (
    agentOverride: "StrategyAgent" | "BrainAgent" | "VoiceAgent" | "OpsAgent",
  ): JarvisGraphRuntimeContext => ({
    definedHabitNames: ["Deep Work"],
    maxParallelAgents: 2,
    ragTopK: 4,
    masterDossierOverride: dossier,
    prisma: undefined,
    hotContext: {
      persona: {
        id: "p1",
        version: 1,
        systemPrompt: "JARVIS baseline persona",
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
      settings: {} as never,
      personaRules: [],
      rollingSummary: "",
      murfUsageChars: 0,
      murfCoolingDown: false,
      cooldownMap: {},
      cacheStatus: "miss",
    },
    retrieveRagFn: async () => ({
      compressedBlock: "- memory chunk",
      chunkCount: 1,
      compressedTokens: 12,
      sqlLatencyMs: 5,
      rewrittenQuery: "test",
    }),
    createModelFn: async () => ({
      primaryCandidate: {
        provider: "gemini",
        model: "gemini-4-hydrogen",
        baseURL: "https://generativelanguage.googleapis.com/v1beta/openai",
        thinkingLevel: "low",
      },
      candidates: [],
      model: {
        invoke: async (messages: BaseMessage[]) => {
          const sys = String(messages[0]?.content ?? "");
          capturedPrompts[agentOverride] = sys;
          return new AIMessage("ok") as unknown;
        },
      } as never,
    }),
  });

  await runStrategyAgentNode(makeFakeState("Review strategy"), {
    configurable: { ctx: makeRuntime("StrategyAgent") },
  });
  await runBrainAgentNode(makeFakeState("Inspect persona"), {
    configurable: { ctx: makeRuntime("BrainAgent") },
  });
  await runVoiceAgentNode(makeFakeState("Morning status"), {
    configurable: { ctx: makeRuntime("VoiceAgent") },
  });
  await runOpsAgentNode(makeFakeState("Log task"), {
    configurable: { ctx: makeRuntime("OpsAgent") },
  });

  assert.ok(
    capturedPrompts.StrategyAgent?.startsWith("[COMPILED MASTER DOSSIER]"),
    "StrategyAgent must receive [COMPILED MASTER DOSSIER] prefix",
  );
  assert.ok(
    capturedPrompts.BrainAgent?.startsWith("[COMPILED MASTER DOSSIER]"),
    "BrainAgent must receive [COMPILED MASTER DOSSIER] prefix",
  );
  assert.equal(
    capturedPrompts.VoiceAgent?.includes("[COMPILED MASTER DOSSIER]"),
    false,
    "VoiceAgent must NOT auto-inject dossier",
  );
  assert.equal(
    capturedPrompts.OpsAgent?.includes("[COMPILED MASTER DOSSIER]"),
    false,
    "OpsAgent must NOT auto-inject dossier",
  );

  // Interview prompt & Job Scout prompt include [COMPILED MASTER DOSSIER]
  const interviewPrompt = buildCommuteInterviewSystemPrompt({
    resumeSummary: "TypeScript & Next.js engineer",
    targetRole: "AI Engineer",
    targetCompany: "Acme",
    masterDossier: dossier,
  });
  assert.ok(interviewPrompt.startsWith("[COMPILED MASTER DOSSIER]"));

  const scoutPrompt = buildJobScoutScoringPrompt({
    url: "https://boards.greenhouse.io/acme/jobs/123",
    pageMarkdown: "Seeking AI Engineer",
    resumeSummary: "Next.js + LangGraph",
    targetRoles: ["AI Engineer"],
    masterDossier: dossier,
  });
  assert.ok(scoutPrompt.startsWith("[COMPILED MASTER DOSSIER]"));

  let passedDossierToScorer: string | null | undefined;
  await scrapeScoreAndQueueCandidate(
    {
      canonicalUrl: "https://boards.greenhouse.io/acme/jobs/123",
      urlHash: "h1",
      atsPlatform: "greenhouse",
    },
    {
      config: {
        targetRoles: ["AI Engineer"],
        locations: ["Remote"],
        minMatchScore: 70,
        dailyMaxQueued: 5,
      },
      resumeSummary: "Next.js",
      masterDossier: dossier,
      geminiKey: null,
    },
    {
      scrapeFn: async () =>
        "Full career job description text that exceeds eighty characters cleanly for unit testing.",
      scoreFn: async (input) => {
        passedDossierToScorer = input.masterDossier;
        return {
          company: "Acme",
          role: "AI Engineer",
          location: "Remote",
          compensationText: null,
          matchScore: 88,
          jdSummary: "Build reliable LLM pipelines and Next.js interfaces.",
          draftAnswers: {
            whyThisCompany: "Great fit.",
            threeLinePitch: "Next.js + LangGraph.",
            relevantExperienceHighlight: "JARVIS v6.",
            workAuthorization: "India",
            noticePeriod: "Immediate",
          },
        };
      },
      createJobFn: async () => ({ id: "job_1" }),
    },
  );
  assert.equal(passedDossierToScorer, dossier);

  // readSelfDossier tool permitted on BrainAgent, OpsAgent, FinanceAgent
  assert.ok(BRAIN_AGENT_CONFIG.allowedTools.includes("readSelfDossier"));
  assert.ok(OPS_AGENT_CONFIG.allowedTools.includes("readSelfDossier"));
  assert.ok(FINANCE_AGENT_CONFIG.allowedTools.includes("readSelfDossier"));

  const toolResult = (await dispatchTool(
    "readSelfDossier",
    JSON.stringify({ section: "Career" }),
    {
      hasUserAnswer: true,
      masterDossierOverride: dossier,
      createdProposals: [],
      pendingQuestion: null,
      mutatedDomains: new Set(),
      verifiedApprovalExecuted: false,
    },
  )) as { found: boolean; section: string; dossier: string };

  assert.equal(toolResult.found, true);
  assert.equal(toolResult.section, "Career");
  assert.ok(
    toolResult.dossier.includes("Built JARVIS v6 Backblaze B2 & Inngest"),
  );
  assert.equal(toolResult.dossier.includes("Always verify invariants"), false);

  // formatCompiledDossierPromptBlock returns empty on null
  assert.equal(formatCompiledDossierPromptBlock(null), "");
});
