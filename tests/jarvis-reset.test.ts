/**
 * @file jarvis-reset.test.ts
 * @description Unit tests for selective JARVIS system reset allowlist, confirmation gate,
 *              FK-safe partial wipes, persona v1 re-seed, and Redis key exclusions.
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";
import {
  DEFAULT_JARVIS_PERSONA_PROMPT,
  DEFAULT_JARVIS_PERSONA_VERSION,
} from "../src/server/jarvis/default-persona";
import {
  buildRedisKeysForCategories,
  executeSelectiveSystemReset,
  PROTECTED_PRISMA_DELEGATES,
  PROTECTED_REDIS_KEY_PATTERNS,
  RESET_CATEGORY_KEYS,
  resetSelectionSchema,
} from "../src/server/jarvis/system-reset-service";

const PROTECTED_REDIS_EXACT = new Set([
  "jarvis:hot:keys:v1",
  "jarvis:hot:settings:v1",
]);

describe("JARVIS selective system reset", () => {
  it("keep reset categories disjoint from protected Prisma delegates", () => {
    const overlap = RESET_CATEGORY_KEYS.filter((k) =>
      (PROTECTED_PRISMA_DELEGATES as readonly string[]).includes(k),
    );
    assert.deepEqual(overlap, []);
  });

  it("rejects forged categories and invalid confirm text via Zod", () => {
    const badCategory = resetSelectionSchema.safeParse({
      categories: ["providerSecret" as "chat_proposals"],
      confirmText: "RESET",
    });
    assert.equal(badCategory.success, false);

    const badConfirm = resetSelectionSchema.safeParse({
      categories: ["chat_proposals"],
      confirmText: "reset",
    });
    assert.equal(badConfirm.success, false);

    const empty = resetSelectionSchema.safeParse({
      categories: [],
      confirmText: "RESET",
    });
    assert.equal(empty.success, false);
  });

  it("executeSelectiveSystemReset rejects before any delete when confirm is wrong", async () => {
    let txStarted = false;
    const mockPrisma = {
      knowledgeEmbedding: { findMany: async () => [] },
      $transaction: async () => {
        txStarted = true;
        return { tasksUnlinked: 0, habitsUnlinked: 0, personaReseeded: false };
      },
    };

    await assert.rejects(
      () =>
        executeSelectiveSystemReset(
          { categories: ["chat_proposals"], confirmText: "nope" as "RESET" },
          { prisma: mockPrisma as never },
        ),
      /Invalid reset payload|RESET/i,
    );
    assert.equal(txStarted, false);
  });

  it("areas-only reset unlinks tasks and habits without deleting them", async () => {
    const ops: string[] = [];
    const mockPrisma = {
      knowledgeEmbedding: { findMany: async () => [] },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          jarvisTask: {
            updateMany: async () => {
              ops.push("task_unlink");
              return { count: 3 };
            },
            deleteMany: async () => {
              ops.push("task_delete");
              return { count: 0 };
            },
          },
          habitDefinition: {
            updateMany: async () => {
              ops.push("habit_unlink");
              return { count: 2 };
            },
            deleteMany: async () => {
              ops.push("habit_delete");
              return { count: 0 };
            },
          },
          workspaceProject: {
            deleteMany: async () => ({ count: 1 }),
          },
          lifeGoal: {
            updateMany: async () => ({ count: 0 }),
            deleteMany: async () => ({ count: 1 }),
          },
          lifeArea: {
            deleteMany: async () => ({ count: 1 }),
          },
        };
        return fn(tx);
      },
    };

    const receipt = await executeSelectiveSystemReset(
      { categories: ["areas_goals_projects"], confirmText: "RESET" },
      {
        prisma: mockPrisma as never,
        deleteB2: async () => ({ deleted: false }),
        redisDel: async () => {},
      },
    );

    assert.ok(ops.includes("task_unlink"));
    assert.ok(ops.includes("habit_unlink"));
    assert.equal(ops.includes("task_delete"), false);
    assert.equal(ops.includes("habit_delete"), false);
    assert.equal(receipt.tasksUnlinked, 3);
    assert.equal(receipt.habitsUnlinked, 2);
  });

  it("persona reset deletes all configs and inserts active v1 in transaction", async () => {
    const personaCapture: {
      version?: number;
      isActive?: boolean;
      systemPrompt?: string;
    } = {};
    const mockPrisma = {
      knowledgeEmbedding: { findMany: async () => [] },
      $transaction: async (fn: (tx: unknown) => Promise<unknown>) => {
        const tx = {
          personaRule: {
            deleteMany: async () => ({ count: 4 }),
          },
          personaConfig: {
            deleteMany: async () => ({ count: 2 }),
            create: async (args: {
              data: {
                version: number;
                isActive: boolean;
                systemPrompt: string;
              };
            }) => {
              personaCapture.version = args.data.version;
              personaCapture.isActive = args.data.isActive;
              personaCapture.systemPrompt = args.data.systemPrompt;
              return { id: "new-v1" };
            },
          },
        };
        return fn(tx);
      },
    };

    const receipt = await executeSelectiveSystemReset(
      { categories: ["persona_rules"], confirmText: "RESET" },
      {
        prisma: mockPrisma as never,
        deleteB2: async () => ({ deleted: false }),
        redisDel: async () => {},
      },
    );

    assert.equal(receipt.personaReseeded, true);
    assert.equal(personaCapture.version, DEFAULT_JARVIS_PERSONA_VERSION);
    assert.equal(personaCapture.isActive, true);
    assert.equal(personaCapture.systemPrompt, DEFAULT_JARVIS_PERSONA_PROMPT);
  });

  it("Redis invalidation keys never touch protected keys, cooldowns, or quotas", () => {
    const keys = buildRedisKeysForCategories(RESET_CATEGORY_KEYS);
    for (const key of keys) {
      assert.equal(PROTECTED_REDIS_EXACT.has(key), false);
      for (const pattern of PROTECTED_REDIS_KEY_PATTERNS) {
        if (pattern.endsWith(":")) {
          assert.equal(
            key.startsWith(pattern),
            false,
            `key ${key} matched ${pattern}`,
          );
        } else {
          assert.notEqual(key, pattern);
        }
      }
    }
    assert.ok(keys.length > 0);
  });
});
