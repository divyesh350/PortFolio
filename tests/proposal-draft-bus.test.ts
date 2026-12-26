import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  PROPOSAL_DRAFT_EVENT,
  publishProposalDraft,
  subscribeProposalDraft,
} from "../src/lib/proposal-draft-bus";

describe("proposal draft bus", () => {
  it("delivers sibling editor updates for the same proposal", () => {
    const received: string[] = [];
    const stop = subscribeProposalDraft((detail) => {
      received.push(
        `${detail.proposalId}:${detail.after.title}:${detail.dirty}`,
      );
    });
    publishProposalDraft({
      proposalId: "p1",
      sourceId: "editor-a",
      revision: 2,
      after: { title: "Jarvis Test chat dirty" },
      dirty: true,
    });
    stop();
    publishProposalDraft({
      proposalId: "p1",
      sourceId: "editor-a",
      revision: 3,
      after: { title: "ignored after unsubscribe" },
      dirty: false,
    });
    assert.deepEqual(received, ["p1:Jarvis Test chat dirty:true"]);
    assert.equal(PROPOSAL_DRAFT_EVENT, "jarvis:proposal-draft");
  });
});
