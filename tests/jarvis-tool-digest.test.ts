import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  buildReadToolDigest,
  isBareCompletedReply,
} from "../src/server/jarvis/graph/tool-result-digest";
import { tryResearchFollowUpRoute } from "../src/server/jarvis/graph/planner";
import type { ExecutedToolRecord } from "../src/server/jarvis/tool-orchestrator";

describe("jarvis tool result digest", () => {
  it("detects bare Completed replies", () => {
    assert.equal(isBareCompletedReply(""), true);
    assert.equal(isBareCompletedReply("Completed."), true);
    assert.equal(isBareCompletedReply("completed"), true);
    assert.equal(isBareCompletedReply("Here are 3 cafes."), false);
  });

  it("builds calendar digest from listCalendarEvents payloads", () => {
    const tools: ExecutedToolRecord[] = [
      {
        name: "listCalendarEvents",
        args: { calendarId: "primary" },
        result: {
          success: true,
          count: 1,
          events: [
            {
              summary: "Standup",
              startIst: "2 Dec, 10:00 am IST",
              endIst: "2 Dec, 10:30 am IST",
            },
          ],
        },
      },
    ];
    const digest = buildReadToolDigest(tools);
    assert.match(digest, /Standup/);
    assert.match(digest, /Primary calendar/);
    assert.ok(!isBareCompletedReply(digest));
  });

  it("builds web search digest when model prose is empty", () => {
    const tools: ExecutedToolRecord[] = [
      {
        name: "webSearch",
        args: { query: "cafes bangalore" },
        result: {
          ok: true,
          content: "1. Blue Tokai — Indiranagar\n2. Third Wave — Koramangala",
        },
      },
    ];
    const digest = buildReadToolDigest(tools);
    assert.match(digest, /Blue Tokai/);
  });
});

describe("research follow-up routing", () => {
  it("routes list follow-ups to ResearchAgent when summary mentions search", () => {
    const route = tryResearchFollowUpRoute(
      "give me the list first",
      "User asked for Bangalore cafes. JARVIS web search found listings.",
    );
    assert.ok(route);
    assert.equal(route.tasks[0]?.agent, "ResearchAgent");
  });

  it("skips routing without prior search context", () => {
    const route = tryResearchFollowUpRoute(
      "give me the list",
      "User said hello.",
    );
    assert.equal(route, null);
  });
});
