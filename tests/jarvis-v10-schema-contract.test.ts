/**
 * @file jarvis-v10-schema-contract.test.ts
 * @description P0 contract tests verifying provider tool-schema normalization
 *              (`toGeminiSchema`, `toGroqSchema`, `toMistralSchema`, `normalizeToolsForProvider`),
 *              dynamic OpsAgent tool slicing, and Gemini/Groq 400 schema error attribution.
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { OPS_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/ops-agent";
import { FINANCE_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/finance-agent";
import { RESEARCH_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/research-agent";
import { BRAIN_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/brain-agent";
import { STRATEGY_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/strategy-agent";
import {
  planTurnTasks,
  preRouteTurn,
} from "../src/server/jarvis/graph/planner";
import {
  buildScopedAgentTools,
  selectOpsToolSlice,
} from "../src/server/jarvis/graph/tool-slice";
import { estimateRequestTokens } from "../src/server/jarvis/router/quota-rotator";
import {
  buildCompactSchemaInstruction,
  isResponseFormatSchemaError,
  isRuntimeToolCallMismatch,
  normalizeOpenAiCompatToolsForProvider,
  normalizeToolsForProvider,
  parseSchemaErrorAttribution,
  toGeminiSchema,
  toGroqSchema,
  toMistralSchema,
  type NormalizedGeminiToolBundle,
  type NormalizedOpenAITool,
} from "../src/server/jarvis/router/tool-schema-normalizer";
import { plannerOutputSchema } from "../src/server/jarvis/graph/planner";
import { getJarvisTools } from "../src/server/jarvis/tool-definitions";
import { dispatchTool } from "../src/server/jarvis/tool-orchestrator";
import type { ToolExecutionContext } from "../src/server/jarvis/tool-orchestrator";
import type { MutatedDomain } from "../src/server/jarvis/proposal-repository";

const GEMINI_FORBIDDEN_KEYS = new Set([
  "$schema",
  "$id",
  "$defs",
  "definitions",
  "$ref",
  "additionalProperties",
  "default",
  "examples",
  "propertyNames",
  "patternProperties",
  "exclusiveMinimum",
  "exclusiveMaximum",
  "const",
  "anyOf",
  "oneOf",
  "allOf",
  "not",
  "strict",
]);

function walkSchema(
  node: unknown,
  visit: (obj: Record<string, unknown>, path: string) => void,
  path = "$",
) {
  if (Array.isArray(node)) {
    node.forEach((item, idx) => walkSchema(item, visit, `${path}[${idx}]`));
    return;
  }
  if (!node || typeof node !== "object") return;
  const obj = node as Record<string, unknown>;
  visit(obj, path);
  for (const [k, v] of Object.entries(obj)) {
    walkSchema(v, visit, `${path}.${k}`);
  }
}

function makeDummyToolCtx(): ToolExecutionContext {
  return {
    hasUserAnswer: true,
    channel: "web",
    createdProposals: [],
    actionChips: [],
    pendingQuestion: null,
    mutatedDomains: new Set<MutatedDomain>(),
    verifiedApprovalExecuted: false,
  };
}

describe("JARVIS v10 P0 — Provider Tool-Schema Normalization Contracts", () => {
  it("normalizes every JARVIS tool and specialist slice for Gemini with zero forbidden keywords or nullable arrays", () => {
    const legacyTools = getJarvisTools(["Gym", "Reading"]);
    assert.ok(legacyTools.length >= 30);

    const specialistConfigs = [
      OPS_AGENT_CONFIG,
      FINANCE_AGENT_CONFIG,
      RESEARCH_AGENT_CONFIG,
      BRAIN_AGENT_CONFIG,
      STRATEGY_AGENT_CONFIG,
    ];

    for (const cfg of specialistConfigs) {
      const { tools } = buildScopedAgentTools(
        cfg.allowedTools,
        ["Gym", "Reading"],
        makeDummyToolCtx(),
        [],
      );
      const geminiBundles = normalizeToolsForProvider(
        tools,
        "gemini",
      ) as NormalizedGeminiToolBundle[];
      if (tools.length === 0) {
        assert.equal(geminiBundles.length, 0);
        continue;
      }
      assert.equal(geminiBundles.length, 1);
      const decls = geminiBundles[0]!.functionDeclarations;
      assert.equal(decls.length, tools.length);

      for (const decl of decls) {
        if (!decl.parameters) continue;
        walkSchema(decl.parameters, (obj, path) => {
          for (const key of Object.keys(obj)) {
            assert.equal(
              GEMINI_FORBIDDEN_KEYS.has(key),
              false,
              `${cfg.agentName}.${decl.name} at ${path} contains Gemini-forbidden key "${key}"`,
            );
          }
          if ("type" in obj) {
            assert.equal(
              typeof obj.type,
              "string",
              `${cfg.agentName}.${decl.name} at ${path} must have string type, got ${JSON.stringify(obj.type)}`,
            );
            assert.notEqual(obj.type, "null");
          }
        });
      }
    }
  });

  it("relaxes pagination/count numeric bounds for Groq (preventing /maxResults 400 tool_use_failed)", () => {
    const { tools } = buildScopedAgentTools(
      OPS_AGENT_CONFIG.allowedTools,
      ["Gym"],
      makeDummyToolCtx(),
      [],
    );
    const groqTools = normalizeToolsForProvider(
      tools,
      "groq",
    ) as NormalizedOpenAITool[];

    const calTool = groqTools.find(
      (t) => t.function.name === "listCalendarEvents",
    );
    assert.ok(calTool);
    const props = calTool.function.parameters.properties as Record<
      string,
      Record<string, unknown>
    >;
    assert.equal(props.maxResults?.maximum, undefined);
    assert.equal(props.maxResults?.minimum, undefined);
    assert.equal(props.daysAhead?.maximum, undefined);
    assert.equal(props.daysAhead?.minimum, undefined);
    assert.ok(
      String(props.maxResults?.description ?? "").includes("Clamped to"),
    );

    const updateTaskTool = groqTools.find(
      (t) => t.function.name === "updateTask",
    );
    assert.ok(updateTaskTool);
    walkSchema(updateTaskTool.function.parameters, (obj, path) => {
      if ("type" in obj) {
        assert.equal(
          typeof obj.type,
          "string",
          `Groq updateTask at ${path} should unwrap nullable array type`,
        );
      }
    });
  });

  it("normalizes schemas cleanly for Mistral Small 4 without defaults or multi-branch anyOf", () => {
    const sample = {
      $schema: "https://json-schema.org/draft/2020-12/schema",
      type: "object",
      properties: {
        description: {
          anyOf: [{ type: "string" }, { type: "null" }],
          default: null,
        },
        count: {
          type: ["integer", "null"],
          default: 10,
        },
      },
      additionalProperties: false,
    };

    const mistral = toMistralSchema(sample);
    const gemini = toGeminiSchema(sample);
    const groq = toGroqSchema(sample);

    walkSchema(mistral, (obj) => {
      assert.equal("default" in obj, false);
      assert.equal("anyOf" in obj, false);
      if ("type" in obj) assert.equal(typeof obj.type, "string");
    });

    assert.equal(
      (gemini.properties as Record<string, { nullable?: boolean }>).description
        ?.nullable,
      true,
    );
    assert.equal(
      (groq.properties as Record<string, { type?: string }>).count?.type,
      "integer",
    );
  });

  it("dynamically slices OpsAgent tools for daily plans & goals below 2,200 tool tokens", () => {
    const dailySlice = selectOpsToolSlice(
      "what is the plan for a day",
      OPS_AGENT_CONFIG.allowedTools,
    );
    assert.ok(dailySlice.length <= 15);
    assert.ok(dailySlice.includes("listTasks"));
    assert.ok(dailySlice.includes("listCalendarEvents"));
    assert.equal(dailySlice.includes("createGmailDraft"), false);

    const { tools } = buildScopedAgentTools(
      dailySlice,
      ["Gym", "Reading"],
      makeDummyToolCtx(),
      [],
    );
    const tokenEst = estimateRequestTokens("what is the plan for a day", tools);
    assert.ok(
      tokenEst <= 2200,
      `Expected <= 2200 tokens for daily plan slice, got ${tokenEst}`,
    );

    const loanSlice = selectOpsToolSlice(
      "Set loan principal as 66000",
      OPS_AGENT_CONFIG.allowedTools,
    );
    assert.ok(loanSlice.includes("saveLifeGoal"));
    assert.ok(loanSlice.includes("updateLifeGoal"));
    assert.ok(loanSlice.length <= 15);
  });

  it("attributes Gemini function_declarations[N] and Groq parameters errors to the exact tool name", () => {
    const names = [
      "getProfile",
      "listTasks",
      "updateTask",
      "listCalendarEvents",
    ];
    const geminiAttr = parseSchemaErrorAttribution(
      new Error(
        "400 Bad Request: * GenerateContentRequest.tools[0].function_declarations[2].parameters.properties[description].type: Proto field is not repeating, cannot start list.",
      ),
      names,
    );
    assert.equal(geminiAttr.isSchemaError, true);
    assert.equal(geminiAttr.toolName, "updateTask");

    const groqAttr = parseSchemaErrorAttribution(
      new Error(
        '400 {"error":{"message":"Tool call validation failed: parameters for tool listCalendarEvents did not match schema: errors: [/maxResults maximum: got 50, want 30]","type":"invalid_request_error","code":"tool_use_failed"}}',
      ),
      names,
    );
    assert.equal(groqAttr.isSchemaError, true);
    assert.equal(groqAttr.toolName, "listCalendarEvents");
  });

  it("normalizes OpenAI-compat manual router tools and pre-routes daily plans as readOnly", async () => {
    const { tools } = buildScopedAgentTools(
      ["listCalendarEvents", "webSearch", "placesSearch"],
      [],
      makeDummyToolCtx(),
      [],
    );
    const groqCompat = normalizeOpenAiCompatToolsForProvider(
      tools as never,
      "groq",
    );
    const listCal = groqCompat.find(
      (t) => t.function.name === "listCalendarEvents",
    );
    assert.ok(listCal);
    const maxResultsSchema = (
      listCal.function.parameters.properties as Record<
        string,
        Record<string, unknown>
      >
    ).maxResults;
    assert.equal(maxResultsSchema?.maximum, undefined);
    assert.match(String(maxResultsSchema?.description ?? ""), /1\.\.30/);

    const placesTool = groqCompat.find(
      (t) => t.function.name === "placesSearch",
    );
    assert.ok(placesTool);
    const pageSizeSchema = (
      placesTool.function.parameters.properties as Record<
        string,
        Record<string, unknown>
      >
    ).pageSize;
    assert.equal(pageSizeSchema?.maximum, undefined);

    // Out-of-range maxResults (e.g. Groq emitting 50) must clamp to <= 30 without ZodError
    const calResult = (await dispatchTool(
      "listCalendarEvents",
      JSON.stringify({ maxResults: 50, daysAhead: 99 }),
      makeDummyToolCtx(),
    )) as { error?: string };
    assert.equal(
      /Number must be less than or equal to 30/i.test(calResult.error ?? ""),
      false,
    );

    const dailyPlan = preRouteTurn("What is the plan for a day?", "web");
    assert.ok(dailyPlan);
    assert.equal(dailyPlan.tasks[0]?.agent, "OpsAgent");
    assert.equal(dailyPlan.tasks[0]?.readOnly, true);

    const chitChat = await planTurnTasks("hi", "", {
      definedHabitNames: [],
      maxParallelAgents: 2,
      ragTopK: 4,
      pendingProposals: [],
    });
    assert.equal(chitChat.entry, "pre_router_voice");
    assert.equal(chitChat.tasks[0]?.agent, "VoiceAgent");
    assert.equal(chitChat.tasks[0]?.readOnly, true);
  });

  it("relaxes all Groq validation constraints (minLength, maxLength, items, pattern, format, exclusiveMin, defaults) and distinguishes runtime mismatches", () => {
    const { tools } = buildScopedAgentTools(
      OPS_AGENT_CONFIG.allowedTools,
      ["Gym"],
      makeDummyToolCtx(),
      [],
    );
    const groqTools = normalizeToolsForProvider(
      tools,
      "groq",
    ) as NormalizedOpenAITool[];

    for (const tool of groqTools) {
      walkSchema(tool.function.parameters, (obj, path) => {
        for (const forbidden of [
          "default",
          "minimum",
          "maximum",
          "exclusiveMinimum",
          "exclusiveMaximum",
          "minLength",
          "maxLength",
          "minItems",
          "maxItems",
          "pattern",
          "format",
          "anyOf",
          "oneOf",
        ]) {
          assert.equal(
            forbidden in obj,
            false,
            `Groq tool ${tool.function.name} at ${path} still contains "${forbidden}"`,
          );
        }
      });
    }

    const schedTool = groqTools.find(
      (t) => t.function.name === "setScheduleWindow",
    );
    assert.ok(schedTool);
    const schedReq = Array.isArray(schedTool.function.parameters.required)
      ? schedTool.function.parameters.required
      : [];
    assert.equal(
      schedReq.includes("kind"),
      false,
      "Defaulted kind field must not be marked required in Groq tool schemas",
    );

    const plannerGroq = toGroqSchema(
      JSON.parse(
        JSON.stringify({
          type: "object",
          properties: {
            tasks: {
              type: "array",
              minItems: 1,
              maxItems: 4,
              items: {
                type: "object",
                properties: {
                  label: { type: "string", minLength: 2, maxLength: 60 },
                  thinkingLevel: {
                    type: "string",
                    enum: ["low", "medium"],
                    default: "low",
                  },
                },
                required: ["label", "thinkingLevel"],
              },
            },
          },
          required: ["tasks"],
        }),
      ),
    );
    assert.match(buildCompactSchemaInstruction(plannerGroq), /tasks/);
    void plannerOutputSchema;

    const runtimeErr = new Error(
      'HTTP 500: Tool call validation failed: parameters for tool "listCalendarEvents" did not match schema',
    );
    assert.equal(isRuntimeToolCallMismatch(runtimeErr), true);
    assert.equal(
      isRuntimeToolCallMismatch(
        new Error("400 invalid JSON schema for response_format: 'extract'"),
      ),
      false,
    );
    assert.equal(
      isResponseFormatSchemaError(
        new Error(
          "HTTP 400: 400 invalid JSON schema for response_format: 'extract'",
        ),
      ),
      true,
    );
  });
});
