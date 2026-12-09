/**
 * @file jarvis-v12-m2-approvals-voice.test.ts
 * @description Unit & contract tests for JARVIS v12 Milestone M2:
 *              - Universal ApprovalCard risk mapping
 *              - Singleton SSE `useApprovalSync` hook & LiveCallStageV2 voice transcript contracts
 */

import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { describe, it } from "node:test";
import { getApprovalRiskLevel } from "../src/components/admin/jarvis/ApprovalCard";

describe("JARVIS v12 M2 — Universal Approval Engine & Live Voice Transcript", () => {
  it("maps proposal kinds to accurate risk tiers", () => {
    assert.equal(getApprovalRiskLevel("delete_calendar_event"), "HIGH");
    assert.equal(getApprovalRiskLevel("browser_apply_submit"), "HIGH");
    assert.equal(getApprovalRiskLevel("log_loan_payment"), "HIGH");
    assert.equal(getApprovalRiskLevel("log_expense"), "MEDIUM");
    assert.equal(getApprovalRiskLevel("create_task"), "LOW");
  });

  it("shares a single SSE connection in useApprovalSync and supports voice headers + ApprovalCard across surfaces", () => {
    const syncSource = fs.readFileSync(
      path.join(process.cwd(), "src/hooks/use-approval-sync.ts"),
      "utf8",
    );
    assert.ok(syncSource.includes("/api/jarvis/approvals/stream"));
    assert.ok(
      syncSource.includes("let activeAbort: AbortController | null = null"),
    );

    const voiceDrawerSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/components/admin/jarvis/live-call-drawer.tsx",
      ),
      "utf8",
    );
    assert.ok(voiceDrawerSource.includes("LiveCallStageV2"));
    assert.ok(voiceDrawerSource.includes("via Voice"));
    assert.ok(voiceDrawerSource.includes("ApprovalCard"));
    assert.ok(voiceDrawerSource.includes("interimTranscript"));

    const chatSource = fs.readFileSync(
      path.join(process.cwd(), "src/components/admin/chat/CommandChatV9.tsx"),
      "utf8",
    );
    assert.ok(chatSource.includes("ApprovalCard"));
    assert.ok(chatSource.includes("useApprovalSync"));

    const dockSource = fs.readFileSync(
      path.join(
        process.cwd(),
        "src/components/admin/browser/LiveBrowserDock.tsx",
      ),
      "utf8",
    );
    assert.ok(dockSource.includes("ApprovalCard"));
    assert.ok(dockSource.includes("useApprovalSync"));
  });
});
