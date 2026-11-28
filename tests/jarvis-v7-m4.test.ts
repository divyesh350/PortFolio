/**
 * @file jarvis-v7-m4.test.ts
 * @description Database-free unit tests for JARVIS v7 Milestone 4:
 *              Goal Architect blueprint schema, title auto-link, snapshot id stripping,
 *              and 7-day drift eligibility.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  goalBlueprintSchema,
  type GoalBlueprint,
} from "../src/server/jarvis/life-os/goal-architect";
import { resolveUniqueTitleMatch } from "../src/server/jarvis/life-os/title-resolver";
import {
  formatLifeOsSnapshotText,
  type LifeOsSnapshotResult,
} from "../src/server/jarvis/life-os/life-os-snapshot";
import {
  DRIFT_THRESHOLD_DAYS,
  isDriftEligible,
} from "../src/server/jarvis/life-os/drift-radar";
import { daysSinceLastActivity } from "../src/server/jarvis/life-os/progress-engine";

const plantedCuid = "clx9plantedcuid0000000001";

describe("JARVIS v7 Milestone 4 — Goal Architect schema", () => {
  it("accepts 2–3 projects, 3–5 tasks, and 1–2 habits", () => {
    const payload: GoalBlueprint = {
      projects: [
        { title: "Launch pad", priority: "high" },
        { title: "Ops runway", priority: "medium" },
      ],
      tasks: [
        {
          title: "Scope MVP",
          projectTitle: "Launch pad",
          priority: "high",
        },
        {
          title: "Wire metrics",
          projectTitle: "Launch pad",
          priority: "medium",
        },
        {
          title: "Draft weekly review",
          projectTitle: "Ops runway",
          priority: "low",
        },
      ],
      habits: [{ name: "Morning focus", targetDays: 5 }],
    };
    const parsed = goalBlueprintSchema.safeParse(payload);
    assert.equal(parsed.success, true);
  });

  it("rejects blueprints outside cardinality bounds", () => {
    const parsed = goalBlueprintSchema.safeParse({
      projects: [{ title: "Only one", priority: "low" }],
      tasks: [
        { title: "A", projectTitle: "Only one", priority: "low" },
        { title: "B", projectTitle: "Only one", priority: "low" },
      ],
      habits: [{ name: "H", targetDays: 3 }],
    });
    assert.equal(parsed.success, false);
  });
});

describe("JARVIS v7 Milestone 4 — Title auto-link", () => {
  const rows = [
    { title: "Ship Portfolio v7", id: "g1" },
    { title: "Ship Portfolio v7", id: "g2" },
    { title: "Train for half marathon", id: "g3" },
  ];

  it("links when exactly one title matches", () => {
    const res = resolveUniqueTitleMatch("Train for half marathon", rows);
    assert.equal(res.ambiguous, false);
    assert.equal(res.match?.id, "g3");
  });

  it("does not link when multiple titles match", () => {
    const res = resolveUniqueTitleMatch("Ship Portfolio v7", rows);
    assert.equal(res.match, null);
    assert.equal(res.ambiguous, true);
    assert.equal(res.matches.length, 2);
  });
});

describe("JARVIS v7 Milestone 4 — Snapshot formatter", () => {
  it("strips planted CUIDs from snapshot text", () => {
    const snapshot: LifeOsSnapshotResult = {
      areas: [{ name: "Career", slug: "career" }],
      goals: [
        {
          title: `Deep work ${plantedCuid}`,
          progressPct: 42,
          horizon: "short",
          status: "on_track",
        },
      ],
      projects: [`Launch ${plantedCuid}`],
      todayTasks: [
        {
          title: `Review PR ${plantedCuid}`,
          status: "todo",
          priority: "high",
        },
      ],
      todayHabits: [{ name: "Gym", completedToday: false, streak: 2 }],
    };
    const text = formatLifeOsSnapshotText(snapshot);
    assert.ok(!text.includes(plantedCuid));
    assert.ok(text.includes("Deep work"));
  });
});

describe("JARVIS v7 Milestone 4 — Drift radar", () => {
  it("flags gaps at or above the 7-day IST threshold", () => {
    const now = new Date("2026-11-28T12:00:00.000Z");
    const eightDaysAgo = new Date(now.getTime() - 8 * 86_400_000);
    const drift = daysSinceLastActivity([eightDaysAgo], now);
    assert.ok(drift !== null && drift >= DRIFT_THRESHOLD_DAYS);
    assert.equal(isDriftEligible(drift), true);
    assert.equal(isDriftEligible(6), false);
    assert.equal(isDriftEligible(null), false);
  });
});
