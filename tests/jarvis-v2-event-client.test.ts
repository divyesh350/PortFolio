import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildReplayEventsUrl,
  createEventStreamState,
  reduceJournalEvent,
} from "../src/lib/jarvis/event-client";
import {
  MemoryStatsSchema,
  TaskListResponseSchema,
} from "../src/lib/jarvis/contracts";

describe("JARVIS 2.0 event client & contracts", () => {
  it("deduplicates out-of-order and duplicate seq/eventId frames (A11)", () => {
    let state = createEventStreamState();
    const first = reduceJournalEvent(state, {
      eventId: "e1",
      seq: 10,
      type: "task.updated",
      data: { state: "running" },
    });
    assert.ok(first.accepted);
    state = first.state;
    assert.equal(state.lastSeq, 10);

    const stale = reduceJournalEvent(state, {
      eventId: "e0",
      seq: 9,
      type: "task.updated",
      data: { state: "queued" },
    });
    assert.equal(stale.accepted, null);
    assert.equal(stale.state.lastSeq, 10);

    const gap = reduceJournalEvent(state, {
      type: "snapshot.required",
      seq: 0,
      data: { afterSeq: 10 },
    });
    assert.equal(gap.state.needsSnapshot, true);
    assert.equal(
      buildReplayEventsUrl(10, "run-1"),
      "/api/jarvis/events?after=10&runId=run-1",
    );
  });

  it("validates TaskListResponse and canonical MemoryStats DTOs", () => {
    const tasks = TaskListResponseSchema.parse({
      items: [
        {
          id: "t1",
          kind: "specialist.research",
          title: "Research FastAPI vs NestJS",
          state: "queued",
          attempt: 0,
          maxAttempts: 3,
          createdAt: "2026-12-28T06:00:00Z",
          updatedAt: "2026-12-28T06:00:00Z",
        },
      ],
      total: 1,
      runtime: "v2",
    });
    assert.equal(tasks.total, 1);

    const stats = MemoryStatsSchema.parse({
      scope: { tenantId: "t1", ownerId: "u1" },
      asOf: "2026-12-28T06:00:00Z",
      activeFacts: 12,
      indexedFacts: 10,
      pendingFacts: 1,
      failedFacts: 1,
      knowledgeNodes: 15,
      vaultNotes: 3,
      vaultChunks: 42,
      visibleSkills: { user: 2, builtin: 4 },
    });
    assert.equal(stats.vaultNotes, 3);
  });
});
