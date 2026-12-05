/**
 * @file jarvis-v10-training-failures.test.ts
 * @description P2 verification suite for Operating Constitution, versioned Specialist
 *              Playbooks, top-3 Exemplar Retriever, and redacted TurnFailure review bundles
 *              across Web, Telegram, and Voice transcripts.
 *
 * @responsibilities
 * - Verify Operating Constitution contains 8 numbered rules and concise prompt formatting.
 * - Verify top-3 exemplar retriever picks intent-matched examples cleanly.
 * - Verify `buildRedactedFailuresReviewBundle` scrubs API keys, Bearer tokens, cookies,
 *   and live browser URLs (Kernel/Anchor/Browserless) while preserving Voice transcript metadata.
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - src/server/jarvis/training/*
 *
 * @usedBy
 * - `pnpm test` CI suite
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  formatOperatingConstitutionBlock,
  OPERATING_CONSTITUTION_RULES,
} from "../src/server/jarvis/training/constitution";
import {
  formatExemplarsPromptBlock,
  selectTopExemplars,
} from "../src/server/jarvis/training/exemplar-retriever";
import {
  buildRedactedFailuresReviewBundle,
  sanitizeFailureText,
  type TurnFailureRecord,
} from "../src/server/jarvis/training/failures-service";
import { formatSpecialistPlaybookBlock } from "../src/server/jarvis/training/playbooks";

describe("JARVIS v10 P2 — Training Constitution, Exemplars & Redacted Failures", () => {
  it("renders 8-rule constitution, versioned playbooks, and top-3 relevant exemplars", () => {
    assert.equal(OPERATING_CONSTITUTION_RULES.length, 8);
    assert.match(formatOperatingConstitutionBlock(), /Live State Supremacy/);
    assert.match(formatSpecialistPlaybookBlock("OpsAgent"), /OpsAgent/);

    const exemplars = selectTopExemplars(
      "OpsAgent",
      "What is the plan for today?",
      3,
    );
    assert.equal(exemplars.length, 3);
    assert.equal(exemplars[0]?.id, "ex-daily-plan");

    const block = formatExemplarsPromptBlock(
      "FinanceAgent",
      "loan remaining",
      2,
    );
    assert.match(block, /BEHAVIORAL EXEMPLARS/);
    assert.match(block, /56,000/);
  });

  it("deeply scrubs secrets, cookies, and Kernel/Anchor/Browserless live URLs from Failures Review Bundles", () => {
    const mockFailures: TurnFailureRecord[] = [
      {
        id: "fail_1",
        channel: "voice",
        userInput:
          "Call API with gsk_1234567890abcdefghijklmnop and Cookie: session=secretvalue123",
        assistantReply: "Opened https://live.onkernel.com/view?token=abc",
        routeClass: "single-write",
        agentName: "OpsAgent",
        provider: "groq",
        model: "openai/gpt-oss-120b",
        errorKind: "rate_limit",
        errorMessage:
          "Authorization: Bearer super_secret_token_999 failed at https://app.anchorbrowser.io/live/123",
        rating: -1,
        correction: "Use softer cadence",
        stateSnapshotJson: {
          version: 3,
          liveUrl: "https://production-sfo.browserless.io/live/xyz",
        },
        toolReceiptsJson: [],
        voiceTranscriptMeta: {
          sttSource: "webspeech",
          confidence: 0.72,
          sttMs: 140,
        },
        status: "open",
        createdAt: new Date("2026-12-04T10:00:00Z"),
        updatedAt: new Date("2026-12-04T10:00:00Z"),
      },
    ];

    const sanitized = sanitizeFailureText(mockFailures[0]!.userInput);
    assert.doesNotMatch(sanitized, /gsk_/);
    assert.doesNotMatch(sanitized, /secretvalue123/);

    const bundle = buildRedactedFailuresReviewBundle(mockFailures);
    assert.equal(bundle.count, 1);
    assert.doesNotMatch(bundle.markdown, /gsk_/);
    assert.doesNotMatch(bundle.markdown, /super_secret_token_999/);
    assert.doesNotMatch(bundle.markdown, /onkernel\.com/);
    assert.doesNotMatch(bundle.markdown, /anchorbrowser\.io/);
    assert.doesNotMatch(bundle.jsonl, /browserless\.io/);
    assert.match(bundle.markdown, /\[REDACTED_LIVE_URL\]/);
    assert.match(bundle.markdown, /webspeech/);
  });
});
