/**
 * @file jarvis-neural-core-region-map.test.ts
 * @description Unit tests for Neural Core brain region mapping (`mapAgentToRegion`
 *              and `mapSseEventToRegion`).
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  BRAIN_REGIONS,
  BRAIN_REGION_IDS,
  mapAgentToRegion,
  mapSseEventToRegion,
} from "../src/components/admin/today/neural-core/region-map";

describe("Neural Core region-map", () => {
  it("exposes the 10 fixed anatomical brain regions", () => {
    assert.equal(BRAIN_REGIONS.length, 10);
    assert.deepEqual(
      [...BRAIN_REGION_IDS],
      [
        "router",
        "planner",
        "strategy",
        "ops",
        "finance",
        "voice",
        "synth",
        "research",
        "rag",
        "tools",
      ],
    );
  });

  it("maps exact and suffixed agent names to their canonical regions", () => {
    assert.equal(mapAgentToRegion("router"), "router");
    assert.equal(mapAgentToRegion("PlannerAgent"), "planner");
    assert.equal(mapAgentToRegion("StrategyAgent"), "strategy");
    assert.equal(mapAgentToRegion("OpsAgent"), "ops");
    assert.equal(mapAgentToRegion("FinanceSpecialistAgent"), "finance");
    assert.equal(mapAgentToRegion("VoiceAgent"), "voice");
    assert.equal(mapAgentToRegion("SynthAgent"), "synth");
    assert.equal(mapAgentToRegion("ResearchScout"), "research");
    assert.equal(mapAgentToRegion("RagRetriever"), "rag");
    assert.equal(mapAgentToRegion("ToolRunner"), "tools");
  });

  it("maps domain/tool names via keyword rules and returns null for unknown/empty", () => {
    assert.equal(mapAgentToRegion("gmail_triage"), "ops");
    assert.equal(mapAgentToRegion("obsidian_search"), "rag");
    assert.equal(mapAgentToRegion("loan_calculator"), "finance");
    assert.equal(mapAgentToRegion("browser_scout"), "research");
    assert.equal(mapAgentToRegion(""), null);
    assert.equal(mapAgentToRegion(null), null);
    assert.equal(mapAgentToRegion("unrelated_xyz_123"), null);
  });

  it("maps SSE events to the appropriate brain regions", () => {
    assert.equal(mapSseEventToRegion("plan_created", {}), "planner");
    assert.equal(mapSseEventToRegion("rag_retrieved", {}), "rag");
    assert.equal(
      mapSseEventToRegion("agent_start", { agent: "FinanceAgent" }),
      "finance",
    );
    assert.equal(
      mapSseEventToRegion("tool_start", { name: "calendar_list" }),
      "ops",
    );
    assert.equal(
      mapSseEventToRegion("tool_start", { name: "custom_exec" }),
      "tools",
    );
    assert.equal(mapSseEventToRegion("token", { delta: "Hi" }), "synth");
    assert.equal(mapSseEventToRegion("done", {}), "synth");
  });
});
