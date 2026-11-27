import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  formatLearnedRulesPromptBlock,
  formatNegativeFeedbackPromptBlock,
} from "../src/server/jarvis/feedback-service";
import {
  JARVIS_HOT_RULES_KEY,
  loadJarvisTurnHotContext,
} from "../src/server/jarvis/hot-cache";
import {
  chunkTextForRag,
  ingestBrainSource,
  normalizeGitHubRepoSlug,
} from "../src/server/jarvis/rag/brain-ingest-service";
import {
  ingestMemoryFacts,
  SUPERSEDE_SIMILARITY_THRESHOLD,
} from "../src/server/jarvis/rag/ingest-memory";
import {
  findMemoryMergeClusters,
  runNightlyMemoryCompaction,
} from "../src/server/jarvis/rag/memory-compactor";
import {
  detectAndPersistPersonaRule,
  looksLikeBehavioralRuleSignal,
} from "../src/server/jarvis/rag/rule-detector";
import { DEFAULT_JARVIS_SETTINGS } from "../src/server/jarvis/voice-settings-repository";

describe("JARVIS v5 Milestone 2 — Interactive Brain & Continual Adaptation", () => {
  it("lowers semantic supersede threshold to 0.80 and scopes superseding strictly within same category", async () => {
    assert.equal(SUPERSEDE_SIMILARITY_THRESHOLD, 0.8);

    const supersededCalls: Array<{ oldIds: string[]; newId: string }> = [];

    const result = await ingestMemoryFacts(
      [{ content: "Current rent is 28000 INR/month", category: "finance" }],
      {
        embedFn: async () => new Array(768).fill(0.05),
        findSimilarActiveFn: async () => [
          {
            id: "mem-career-false-positive",
            content: "Worked on 28000 req/s service",
            category: "career",
            similarity: 0.91,
          },
          {
            id: "mem-old-rent",
            content: "Current rent is 24000 INR/month",
            category: "finance",
            similarity: 0.83,
          },
        ],
        checkConflictFn: async (existing) => ({
          conflicts: existing.includes("24000"),
          isExactDuplicate: false,
        }),
        insertMemoryFn: async () => {},
        supersedeOldFactsFn: async (oldIds, newId) => {
          supersededCalls.push({ oldIds, newId });
        },
      },
    );

    assert.equal(result.savedFacts.length, 1);
    assert.deepEqual(result.supersededIds, ["mem-old-rent"]);
    assert.equal(supersededCalls.length, 1);
  });

  it("detects behavioral rules, skips trivial chat turns, and supersedes conflicting scope rules", async () => {
    assert.equal(looksLikeBehavioralRuleSignal("ok thanks"), false);
    assert.equal(
      looksLikeBehavioralRuleSignal(
        "Always reply in Hindi when I am on a commute voice call",
      ),
      true,
    );

    let cacheInvalidated = false;
    let updatedSuperseded: {
      ids: string[];
      supersededById: string;
    } | null = null as { ids: string[]; supersededById: string } | null;

    const mockPrisma = {
      personaRule: {
        findMany: async () => [
          {
            id: "rule-old-lang",
            ruleText: "Always reply strictly in English during voice calls.",
            scope: "voice",
            sourceMessageId: null,
            isActive: true,
            supersededById: null,
            createdAt: new Date("2026-11-20"),
            updatedAt: new Date("2026-11-20"),
          },
        ],
      },
      $transaction: async (
        fn: (tx: Record<string, unknown>) => Promise<unknown>,
      ) => {
        const tx = {
          personaRule: {
            create: async ({ data }: { data: Record<string, unknown> }) => ({
              ...data,
              createdAt: new Date(),
              updatedAt: new Date(),
              supersededById: null,
            }),
            updateMany: async ({
              where,
              data,
            }: {
              where: { id: { in: string[] } };
              data: { supersededById: string };
            }) => {
              updatedSuperseded = {
                ids: where.id.in,
                supersededById: data.supersededById,
              };
              return { count: where.id.in.length };
            },
          },
        };
        return fn(tx);
      },
    };

    const trivial = await detectAndPersistPersonaRule(
      "Got it!",
      "Sure thing.",
      {
        prismaOverride: mockPrisma,
        classifyFn: async () => {
          throw new Error("Should not invoke classifier for trivial input");
        },
      },
    );
    assert.equal(trivial.savedRule, null);

    const saved = await detectAndPersistPersonaRule(
      "From now on, always respond in Hindi during commute calls",
      "Understood, switching commute voice replies to Hindi.",
      {
        prismaOverride: mockPrisma,
        sourceMessageId: "msg-voice-42",
        invalidateCachesFn: async () => {
          cacheInvalidated = true;
        },
        classifyFn: async () => ({
          detected: true,
          ruleText: "Respond in Hindi during commute voice calls.",
          scope: "voice",
          supersedeRuleIds: ["rule-old-lang"],
        }),
      },
    );

    assert.ok(saved.savedRule);
    assert.equal(saved.supersededCount, 1);
    assert.equal(cacheInvalidated, true);
    assert.deepEqual(updatedSuperseded?.ids, ["rule-old-lang"]);
  });

  it("compacts cosine >= 0.82 memories within matching (category, isPublic) partition only", async () => {
    const vBase = "[1,0,0,0]";
    const vNear = "[0.99,0.14,0,0]"; // cos ~ 0.99

    const clusters = findMemoryMergeClusters([
      { id: "a", vectorText: vBase },
      { id: "b", vectorText: vNear },
      { id: "c", vectorText: "[0,1,0,0]" },
    ]);
    assert.equal(clusters.length, 1);
    assert.equal(clusters[0]!.length, 2);

    const appliedMerges: Array<{ ids: string[]; isPublic: boolean }> = [];
    const compRes = await runNightlyMemoryCompaction({
      skipCronLog: true,
      loadActiveRowsFn: async () => [
        {
          id: "pub-1",
          content: "Built Next.js portfolio with Three.js",
          category: "career",
          title: null,
          sourceType: "resume",
          sourceRef: null,
          isPublic: true,
          vectorText: vBase,
        },
        {
          id: "priv-1",
          content: "Built Next.js portfolio with Three.js internal notes",
          category: "career",
          title: null,
          sourceType: "chat",
          sourceRef: null,
          isPublic: false,
          vectorText: vBase,
        },
      ],
      mergeClusterFn: async () => "Merged text",
      embedFn: async () => [1, 0, 0, 0],
      applyMergeFn: async ({ cluster }) => {
        appliedMerges.push({
          ids: cluster.map((c) => c.id),
          isPublic: cluster[0]!.isPublic,
        });
      },
    });

    // Crucial firewall check: pub-1 (isPublic: true) and priv-1 (isPublic: false) MUST NOT merge!
    assert.equal(compRes.clustersMerged, 0);
    assert.equal(appliedMerges.length, 0);
  });

  it("loads active PersonaRules in Redis hot MGET and formats Layer 1 + Layer 3 prompt blocks", async () => {
    const requestedKeys: string[] = [];
    const store = new Map<string, unknown>();

    const fakeRedis = {
      mget: async <T = unknown[]>(...keys: string[]) => {
        requestedKeys.push(...keys);
        return keys.map((k) => store.get(k) ?? null) as unknown as T;
      },
      set: async (key: string, value: unknown) => {
        store.set(key, value);
        return "OK";
      },
      del: async (...keys: string[]) => {
        keys.forEach((k) => store.delete(k));
        return keys.length;
      },
    };

    const hot = await loadJarvisTurnHotContext({
      redis: fakeRedis,
      loadPersona: async () => ({
        id: "p1",
        version: 1,
        systemPrompt: "Base persona",
        changeSummary: "",
        isActive: true,
        createdAt: new Date(),
      }),
      loadProfile: async () => ({
        goals: [],
        habits: [],
        scheduleWindows: [],
        isEmpty: false,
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
      loadSettings: async () => ({ ...DEFAULT_JARVIS_SETTINGS }),
      loadRules: async () => [
        {
          id: "r1",
          ruleText: "Always quote rupees in INR.",
          scope: "finance",
        },
        {
          id: "r2",
          ruleText: "Keep replies concise.",
          scope: "global",
        },
      ],
    });

    assert.ok(requestedKeys.includes(JARVIS_HOT_RULES_KEY));
    assert.equal(hot.personaRules?.length, 2);

    const rulesBlock = formatLearnedRulesPromptBlock(
      hot.personaRules!,
      "FinanceAgent",
    );
    assert.match(rulesBlock, /\[LEARNED OPERATING RULES\]/);
    assert.match(rulesBlock, /INR/);

    const fbBlock = formatNegativeFeedbackPromptBlock("FinanceAgent", [
      {
        id: "fb-1",
        agentName: "FinanceAgent",
        correction: "Never convert INR amounts into USD unless asked.",
        createdAt: new Date().toISOString(),
      },
    ]);
    assert.match(
      fbBlock,
      /\[RECENT USER CORRECTIONS — DO NOT REPEAT \(FinanceAgent\)\]/,
    );
    assert.match(fbBlock, /Never convert INR amounts/);
  });

  it("chunks unified knowledge text (~800 chars overlapping) and normalizes GitHub slugs", async () => {
    const longDoc = Array.from(
      { length: 30 },
      (_, i) =>
        `Paragraph ${i + 1}: Architecture decision detailing pgvector cosine indexing and Redis hot cache partitioning.`,
    ).join("\n\n");

    const chunks = chunkTextForRag(longDoc, 800, 120);
    assert.ok(chunks.length >= 3);
    assert.ok(chunks.every((c) => c.length <= 820));

    assert.equal(
      normalizeGitHubRepoSlug("https://github.com/divyesh/jarvis-os.git"),
      "divyesh/jarvis-os",
    );

    const rows: Array<{ isPublic: boolean; sourceType: string }> = [];
    const ingested = await ingestBrainSource({
      sourceType: "text",
      title: "Architecture Spec",
      rawText: longDoc,
      category: "venture",
      isPublic: false,
      embedFn: async () => new Array(768).fill(0.01),
      insertRowFn: async (r) => {
        rows.push({ isPublic: r.isPublic, sourceType: r.sourceType });
      },
    });

    assert.equal(ingested.chunkCount, chunks.length);
    assert.ok(
      rows.every((r) => r.isPublic === false && r.sourceType === "text"),
    );
  });
});
