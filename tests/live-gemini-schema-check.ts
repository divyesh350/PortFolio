/**
 * @file live-gemini-schema-check.ts
 * @description Nightly/gated live schema probe (`LIVE_GEMINI_TEST=1`) verifying that
 *              every normalized JARVIS tool declaration is accepted by `gemini-4-hydrogen`
 *              without Protobuf 400 errors.
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { HumanMessage } from "@langchain/core/messages";
import { OPS_AGENT_CONFIG } from "../src/server/jarvis/graph/agents/ops-agent";
import { buildScopedAgentTools } from "../src/server/jarvis/graph/tool-slice";
import { createRoutedChatModel } from "../src/server/jarvis/router/model-factory";
import type { MutatedDomain } from "../src/server/jarvis/proposal-repository";

const LIVE_ENABLED =
  process.env.LIVE_GEMINI_TEST === "1" && Boolean(process.env.GEMINI_API_KEY);

describe("JARVIS v10 P0 — Live Gemini Schema Probe", () => {
  it("accepts all normalized OpsAgent tool declarations on gemini-4-hydrogen", async (t) => {
    if (!LIVE_ENABLED) {
      t.skip(
        "Set LIVE_GEMINI_TEST=1 and GEMINI_API_KEY to run live Gemini probe.",
      );
      return;
    }

    const { tools } = buildScopedAgentTools(
      OPS_AGENT_CONFIG.allowedTools,
      ["Gym"],
      {
        hasUserAnswer: true,
        channel: "web",
        createdProposals: [],
        actionChips: [],
        pendingQuestion: null,
        mutatedDomains: new Set<MutatedDomain>(),
        verifiedApprovalExecuted: false,
      },
      [],
    );

    const { model } = await createRoutedChatModel("ops", {
      agentName: "LiveSchemaProbe",
      tools,
      skipQuotaRotation: true,
      resolvedKeys: {
        gemini: process.env.GEMINI_API_KEY!,
        groq: null,
        mistral: null,
        openrouter: null,
      },
    });

    const res = await model.invoke([
      new HumanMessage("Reply with exactly OK and call no tools."),
    ]);
    assert.ok(res);
  });
});
