/**
 * @file jarvis-v10-eval-runner.test.ts
 * @description Golden Eval Runner loading all S1–S9 (`T1–T15`) JSONL test cases from
 *              `tests/evals/golden/*.jsonl` and enforcing the >= 95% release gate under
 *              `pnpm test:evals`. Supports optional live LLM judge when `RUN_LIVE_LLM_EVAL=1`.
 *
 * @responsibilities
 * - Parse every JSONL file under `tests/evals/golden/`.
 * - Execute deterministic contract checks per case kind (`loan_math`, `route`,
 *   `tool_idempotency`, `tool_slice`, `pre_route`, `memory_hygiene`,
 *   `schema_normalization`, `user_facing_error`, `error_classify`, `outbound_format`,
 *   `write_safe`, `telegram_chunk`, `quota_rotation`, `strip_ids`, `salutation`,
 *   `constitution`).
 * - Assert aggregate pass rate >= 0.95 (95%) for release gate.
 *
 * @dependencies
 * - node:fs, node:path, node:test, node:assert/strict
 * - src/server/jarvis/*
 *
 * @usedBy
 * - `pnpm test:evals`
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, it } from "node:test";
import assert from "node:assert/strict";
import { resolveUserSalutation } from "../../src/server/jarvis/default-persona";
import {
  formatOutboundMessage,
  stripInternalIds,
} from "../../src/server/jarvis/formatters/outbound-formatter";
import { OPS_AGENT_CONFIG } from "../../src/server/jarvis/graph/agents/ops-agent";
import {
  classifyTurnIntent,
  preRouteTurn,
  resolveFollowUpWithContext,
} from "../../src/server/jarvis/graph/planner";
import {
  matchesTier1BriefIntent,
  shouldBailTier1FastRead,
} from "../../src/server/jarvis/router/tier1-fast-read";
import type { JarvisChannel } from "../../src/server/jarvis/graph/state";
import {
  buildScopedAgentTools,
  selectOpsToolSlice,
} from "../../src/server/jarvis/graph/tool-slice";
import {
  classifyMemoryItem,
  hasTypedStateHome,
} from "../../src/server/jarvis/rag/memory-hygiene";
import { clearLocalCooldownsForTests } from "../../src/server/jarvis/circuit-breaker";
import {
  createRoutedChatModel,
  isWriteSafeModel,
} from "../../src/server/jarvis/router/model-factory";
import type { LlmProviderName } from "../../src/server/jarvis/types";
import {
  clearLocalQuotaCountersForTests,
  estimateRequestTokens,
  getTpmQuotaKey,
} from "../../src/server/jarvis/router/quota-rotator";
import { classifyBrowserIntent } from "../../src/server/jarvis/browser/intent-router";
import { getApprovalRiskLevel } from "../../src/components/admin/jarvis/ApprovalCard";
import { compileBehaviorPrefsBlock } from "../../src/components/admin/BehaviorPreferencesMatrix";
import { validateExternalHttpUrl } from "../../src/server/net/ssrf-guard";
import {
  normalizeToolsForProvider,
  type NormalizedGeminiToolBundle,
  type NormalizedOpenAITool,
} from "../../src/server/jarvis/router/tool-schema-normalizer";
import { computeDerivedGoalProgress } from "../../src/server/jarvis/state-selectors";
import {
  chunkTelegramMessage,
  MAX_TELEGRAM_CHARS,
} from "../../src/server/jarvis/telegram-service";
import { dispatchTool } from "../../src/server/jarvis/tool-orchestrator";
import {
  OPERATING_CONSTITUTION_RULES,
  formatOperatingConstitutionBlock,
} from "../../src/server/jarvis/training/constitution";
import { formatSpecialistPlaybookBlock } from "../../src/server/jarvis/training/playbooks";
import { classifyErrorKind } from "../../src/server/jarvis/usage-log";
import { toUserFacingError } from "../../src/server/jarvis/user-facing-error";

interface GoldenCase {
  id: string;
  suite: string;
  module: string;
  kind: string;
  input: Record<string, unknown>;
  expected: Record<string, unknown>;
}

const GEMINI_FORBIDDEN = new Set([
  "$schema",
  "additionalProperties",
  "anyOf",
  "oneOf",
  "allOf",
  "default",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "const",
]);

function walkSchemaAssertNoForbidden(
  node: unknown,
  issues: string[],
  nodePath = "$",
): void {
  if (Array.isArray(node)) {
    node.forEach((item, i) =>
      walkSchemaAssertNoForbidden(item, issues, `${nodePath}[${i}]`),
    );
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  for (const k of Object.keys(obj)) {
    if (GEMINI_FORBIDDEN.has(k)) {
      issues.push(`${nodePath}.${k}`);
    }
  }
  if ("type" in obj && typeof obj.type !== "string") {
    issues.push(`${nodePath}.type(array)`);
  }
  for (const [k, v] of Object.entries(obj)) {
    if (k !== "enum")
      walkSchemaAssertNoForbidden(v, issues, `${nodePath}.${k}`);
  }
}

function loadGoldenCases(): GoldenCase[] {
  const goldenDir = path.join(process.cwd(), "tests/evals/golden");
  const files = fs
    .readdirSync(goldenDir)
    .filter((f) => f.endsWith(".jsonl"))
    .sort();

  const cases: GoldenCase[] = [];
  for (const file of files) {
    const raw = fs.readFileSync(path.join(goldenDir, file), "utf8");
    for (const line of raw.split(/\r?\n/)) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      cases.push(JSON.parse(trimmed) as GoldenCase);
    }
  }
  return cases;
}

async function runGoldenCase(
  c: GoldenCase,
): Promise<{ ok: boolean; reason?: string }> {
  const inp = c.input;
  const exp = c.expected;

  switch (c.kind) {
    case "loan_math": {
      const res = computeDerivedGoalProgress({
        kind: "loan_principal",
        status: "active",
        target: Number(inp.initialPrincipal),
        current: Number(inp.staleCurrent),
        loanTotalPaidRupees: Number(inp.paid),
      });
      const ok =
        res.progressPct === exp.progressPct &&
        res.effectiveCurrent === exp.remaining;
      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: `got pct=${res.progressPct}, rem=${res.effectiveCurrent}`,
          };
    }

    case "route": {
      const text = String(inp.text ?? "");
      const channel = (inp.channel as JarvisChannel) ?? "web";
      const lastAssistant =
        typeof inp.lastAssistantMessage === "string"
          ? inp.lastAssistantMessage
          : undefined;
      const followUp = lastAssistant
        ? resolveFollowUpWithContext(
            text,
            `JARVIS: ${lastAssistant}`,
            lastAssistant,
          )
        : { resolvedInput: text };
      const routeClass = classifyTurnIntent(followUp.resolvedInput, {
        channel,
        lastAssistantMessage: lastAssistant,
        recentSummary: lastAssistant,
        pendingProposalsCount: Number(inp.pendingProposalsCount ?? 0),
      });
      if (exp.routeClass && routeClass !== exp.routeClass) {
        return {
          ok: false,
          reason: `expected routeClass=${exp.routeClass}, got ${routeClass}`,
        };
      }
      if (exp.preRouteAgent) {
        const pr = preRouteTurn(text, channel);
        const agent = pr?.tasks[0]?.agent;
        if (agent !== exp.preRouteAgent) {
          return {
            ok: false,
            reason: `expected preRouteAgent=${exp.preRouteAgent}, got ${agent}`,
          };
        }
      }
      return { ok: true };
    }

    case "tier1_fast_read": {
      const text = String(inp.text ?? "");
      const bail = shouldBailTier1FastRead(text);
      if (typeof exp.bail === "boolean" && bail !== exp.bail) {
        return {
          ok: false,
          reason: `expected bail=${exp.bail}, got ${bail}`,
        };
      }
      if (typeof exp.matchesBrief === "boolean") {
        const hit = matchesTier1BriefIntent(text);
        if (hit !== exp.matchesBrief) {
          return {
            ok: false,
            reason: `expected matchesBrief=${exp.matchesBrief}, got ${hit}`,
          };
        }
      }
      return { ok: true };
    }

    case "pre_route": {
      const pr = preRouteTurn(
        String(inp.text ?? ""),
        (inp.channel as JarvisChannel) ?? "web",
        [],
        String(inp.recentSummary ?? ""),
        [],
      );
      if (!pr) return { ok: false, reason: "preRouteTurn returned null" };
      if (exp.entry && pr.entry !== exp.entry) {
        return {
          ok: false,
          reason: `expected entry=${exp.entry}, got ${pr.entry}`,
        };
      }
      if (exp.agent && pr.tasks[0]?.agent !== exp.agent) {
        return {
          ok: false,
          reason: `expected agent=${exp.agent}, got ${pr.tasks[0]?.agent}`,
        };
      }
      return { ok: true };
    }

    case "tool_idempotency": {
      let proposals = 0;
      const existing = inp.existing as Record<string, unknown>;
      const mockPrisma = {
        lifeGoal: {
          findFirst: async () => existing,
          upsert: async () => existing,
        },
        jarvisProposal: {
          updateMany: async () => ({ count: 0 }),
          findFirst: async () => null,
          findMany: async () => [],
          create: async (args: { data?: Record<string, unknown> }) => {
            proposals += 1;
            return { id: "prop_eval", ...(args.data ?? {}) };
          },
        },
      };
      const ctx = {
        hasUserAnswer: true,
        channel: "web" as const,
        prisma: mockPrisma as never,
        createdProposals: [],
        actionChips: [],
        pendingQuestion: null,
        mutatedDomains: new Set(),
        verifiedApprovalExecuted: false,
      };
      const out = (await dispatchTool(
        String(inp.tool),
        JSON.stringify(inp.args ?? {}),
        ctx as never,
      )) as { status?: string };
      if (out.status !== exp.status || proposals !== exp.proposalsCreated) {
        return {
          ok: false,
          reason: `got status=${out.status}, proposals=${proposals}`,
        };
      }
      return { ok: true };
    }

    case "tool_slice": {
      const sliced = selectOpsToolSlice(
        String(inp.instruction ?? ""),
        OPS_AGENT_CONFIG.allowedTools,
      );
      const { tools } = buildScopedAgentTools(
        sliced,
        ["Gym"],
        {
          hasUserAnswer: true,
          channel: "web",
          createdProposals: [],
          actionChips: [],
          pendingQuestion: null,
          mutatedDomains: new Set(),
          verifiedApprovalExecuted: false,
        },
        [],
      );
      const tokens = estimateRequestTokens([], tools);
      for (const reqTool of (exp.includesTools as string[]) ?? []) {
        if (!sliced.includes(reqTool)) {
          return { ok: false, reason: `missing tool ${reqTool}` };
        }
      }
      for (const exclTool of (exp.excludesTools as string[]) ?? []) {
        if (sliced.includes(exclTool)) {
          return { ok: false, reason: `unexpected tool ${exclTool}` };
        }
      }
      if (exp.maxTokens && tokens > Number(exp.maxTokens)) {
        return { ok: false, reason: `tokens ${tokens} > ${exp.maxTokens}` };
      }
      return { ok: true };
    }

    case "memory_hygiene": {
      const content = String(inp.content ?? "");
      const typedHome = hasTypedStateHome(content);
      if (typedHome !== exp.hasTypedStateHome) {
        return { ok: false, reason: `hasTypedStateHome=${typedHome}` };
      }
      if (exp.kind || exp.entityKey) {
        const cls = classifyMemoryItem(
          content,
          String(inp.category ?? "personal"),
        );
        if (exp.kind && cls.kind !== exp.kind) {
          return {
            ok: false,
            reason: `expected kind=${exp.kind}, got ${cls.kind}`,
          };
        }
        if (exp.entityKey && cls.entityKey !== exp.entityKey) {
          return {
            ok: false,
            reason: `expected entityKey=${exp.entityKey}, got ${cls.entityKey}`,
          };
        }
      }
      return { ok: true };
    }

    case "schema_normalization": {
      const { tools } = buildScopedAgentTools(
        OPS_AGENT_CONFIG.allowedTools,
        ["Gym"],
        {
          hasUserAnswer: true,
          channel: "web",
          createdProposals: [],
          actionChips: [],
          pendingQuestion: null,
          mutatedDomains: new Set(),
          verifiedApprovalExecuted: false,
        },
        [],
      );
      if (inp.provider === "gemini") {
        const bundles = normalizeToolsForProvider(
          tools,
          "gemini",
        ) as NormalizedGeminiToolBundle[];
        const issues: string[] = [];
        for (const decl of bundles[0]?.functionDeclarations ?? []) {
          walkSchemaAssertNoForbidden(decl.parameters, issues, decl.name);
        }
        return issues.length === 0
          ? { ok: true }
          : { ok: false, reason: issues.slice(0, 3).join(", ") };
      }
      const groqTools = normalizeToolsForProvider(
        tools,
        "groq",
      ) as NormalizedOpenAITool[];
      const target = groqTools.find(
        (t) => t.function.name === String(inp.toolName),
      );
      const props = (target?.function.parameters.properties ?? {}) as Record<
        string,
        Record<string, unknown>
      >;
      const maxRes = props.maxResults ?? {};
      const ok = !("minimum" in maxRes) && !("maximum" in maxRes);
      return ok
        ? { ok: true }
        : { ok: false, reason: "numeric bounds remained" };
    }

    case "user_facing_error": {
      const mapped = toUserFacingError({
        err: new Error(String(inp.message ?? "")),
        mutated: false,
        retryPrompt: "test",
        channel: "web",
      });
      const hasUrl = /https?:\/\//i.test(mapped.text);
      const hasStack = /\n\s*at\s+/i.test(mapped.text);
      return !hasUrl && !hasStack
        ? { ok: true }
        : { ok: false, reason: mapped.text };
    }

    case "error_classify": {
      const kind = classifyErrorKind(
        String(inp.message ?? ""),
        Number(inp.statusCode ?? 400),
      );
      return kind === exp.errorKind
        ? { ok: true }
        : { ok: false, reason: `got kind=${kind}` };
    }

    case "outbound_format": {
      const out = formatOutboundMessage(
        String(inp.text ?? ""),
        (inp.channel as JarvisChannel) ?? "voice",
      );
      const hasMd = /(\*\*|^-\s|\n-\s)/m.test(out);
      return !hasMd ? { ok: true } : { ok: false, reason: out };
    }

    case "write_safe": {
      const safe = isWriteSafeModel({
        provider: String(inp.provider) as LlmProviderName,
        model: String(inp.model),
      });
      return safe === exp.writeSafe
        ? { ok: true }
        : { ok: false, reason: `writeSafe=${safe}` };
    }

    case "telegram_chunk": {
      const longText =
        "<p>" + "x ".repeat(Number(inp.length ?? 8000) / 2) + "</p>";
      const chunks = chunkTelegramMessage(longText);
      const ok =
        chunks.length >= Number(exp.minChunks ?? 2) &&
        chunks.every(
          (ch) => ch.length <= Number(exp.maxChunkChars ?? MAX_TELEGRAM_CHARS),
        );
      return ok
        ? { ok: true }
        : { ok: false, reason: `chunks=${chunks.length}` };
    }

    case "quota_rotation": {
      const tpmKey = getTpmQuotaKey("gemini", "gemini-4-hydrogen");
      const routed = await createRoutedChatModel("ops", {
        agentName: "OpsAgent",
        requireWriteSafe: true,
        estimatedInputTokens: 1500,
        quotaMap: { [tpmKey]: 235_000 },
        resolvedKeys: {
          gemini: "AIzaFake",
          groq: "gsk_Fake",
          mistral: "mis_Fake",
          openrouter: "sk-or-v1-Fake",
        },
        isCoolingDownFn: async () => false,
        setCooldownFn: async () => {},
      });
      const ok =
        routed.primaryCandidate.provider === exp.rotatedToProvider &&
        isWriteSafeModel({
          provider: routed.primaryCandidate.provider,
          model: routed.primaryCandidate.model,
        });
      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: `routed=${routed.primaryCandidate.provider}:${routed.primaryCandidate.model}`,
          };
    }

    case "strip_ids": {
      const out = stripInternalIds(String(inp.text ?? ""));
      const hasCuid = /\bc[a-z0-9]{10,}\b/i.test(out);
      return !hasCuid ? { ok: true } : { ok: false, reason: out };
    }

    case "salutation": {
      const sal = resolveUserSalutation({
        settings: { preferredAddress: String(inp.preferredAddress ?? "") },
      } as never);
      return sal === exp.contains ? { ok: true } : { ok: false, reason: sal };
    }

    case "constitution": {
      const cBlock = formatOperatingConstitutionBlock();
      const pBlock = formatSpecialistPlaybookBlock("OpsAgent");
      const ok =
        OPERATING_CONSTITUTION_RULES.length === Number(exp.hasRulesCount) &&
        cBlock.includes("Live State Supremacy") &&
        pBlock.includes("OpsAgent");
      return ok
        ? { ok: true }
        : { ok: false, reason: "constitution/playbook mismatch" };
    }

    case "browser_disambiguation": {
      const res = classifyBrowserIntent(
        String(inp.text ?? ""),
        String(inp.mode ?? "ask") as "ask" | "docker" | "external",
      );
      const ok =
        res.action === exp.action &&
        (!exp.siteLabel || res.siteLabel === exp.siteLabel) &&
        (exp.isMediaOrDrm === undefined ||
          res.isMediaOrDrm === Boolean(exp.isMediaOrDrm));
      return ok
        ? { ok: true }
        : {
            ok: false,
            reason: `action=${res.action}, site=${res.siteLabel}`,
          };
    }

    case "approval_risk": {
      const risk = getApprovalRiskLevel(String(inp.kind ?? ""));
      return risk === exp.risk
        ? { ok: true }
        : { ok: false, reason: `risk=${risk}` };
    }

    case "behavior_compile": {
      const block = compileBehaviorPrefsBlock({
        behaviorStyleTone: String(inp.behaviorStyleTone ?? "efficient"),
        behaviorWarmth: String(inp.behaviorWarmth ?? "default"),
        behaviorEnthusiasm: String(inp.behaviorEnthusiasm ?? "default"),
        behaviorEmoji: String(inp.behaviorEmoji ?? "default"),
        behaviorVisualAnswers: String(inp.behaviorVisualAnswers ?? "default"),
        behaviorHeadersLists: String(inp.behaviorHeadersLists ?? "default"),
        browserLaunchDefault: String(inp.browserLaunchDefault ?? "ask"),
      });
      const expectedTokens = Array.isArray(exp.includes)
        ? (exp.includes as string[])
        : [];
      const missing = expectedTokens.filter((tok) => !block.includes(tok));
      return missing.length === 0
        ? { ok: true }
        : { ok: false, reason: `missing=${missing.join(",")}` };
    }

    case "ssrf_guard": {
      const blockedUrls = Array.isArray(inp.blockedUrls)
        ? (inp.blockedUrls as string[])
        : [];
      let blockedCount = 0;
      for (const raw of blockedUrls) {
        const res = validateExternalHttpUrl(raw);
        if (!res.ok) {
          blockedCount += 1;
        }
      }
      const allowedOk = validateExternalHttpUrl(
        String(inp.allowedUrl ?? ""),
      ).ok;
      return blockedCount === Number(exp.blockedCount) &&
        allowedOk === Boolean(exp.allowedOk)
        ? { ok: true }
        : {
            ok: false,
            reason: `blocked=${blockedCount}, allowedOk=${allowedOk}`,
          };
    }

    default:
      return { ok: false, reason: `Unknown case kind: ${c.kind}` };
  }
}

describe("JARVIS v10 P2 — Golden S1–S9 Eval Suite (>= 95% Release Gate)", () => {
  afterEach(() => {
    clearLocalCooldownsForTests();
    clearLocalQuotaCountersForTests();
  });

  it("achieves >= 95% pass rate across all S1–S9 golden cases", async () => {
    const cases = loadGoldenCases();
    assert.ok(
      cases.length >= 25,
      `Expected >=25 golden cases, got ${cases.length}`,
    );

    const failures: string[] = [];
    for (const item of cases) {
      const res = await runGoldenCase(item);
      if (!res.ok) {
        failures.push(
          `[${item.id}] (${item.suite}/${item.module}): ${res.reason}`,
        );
      }
    }

    const passCount = cases.length - failures.length;
    const passRate = passCount / cases.length;
    assert.ok(
      passRate >= 0.95,
      `Eval pass rate ${(passRate * 100).toFixed(1)}% < 95%. Failures:\n${failures.join("\n")}`,
    );
  });
});
