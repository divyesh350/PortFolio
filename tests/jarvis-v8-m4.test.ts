/**
 * @file jarvis-v8-m4.test.ts
 * @description Unit tests for JARVIS v8 Milestone 4 (Selective Reset v8 Hardening):
 *              - Protects `jarvis:google:access-token:v1`, `providerSecret`, `jarvisSettings`,
 *                and public CMS tables across full factory resets.
 *              - Clears v8 `jarvis:pending-slot:<channel>` keys when `chat_proposals` is selected.
 *              - Verifies preview summary communicates Google OAuth protection.
 *
 * @dependencies
 * - node:test, node:assert/strict
 * - src/server/jarvis/system-reset-service
 * - src/server/jarvis/google/google-auth
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import assert from "node:assert/strict";
import { describe, it } from "node:test";

import { GOOGLE_ACCESS_TOKEN_CACHE_KEY } from "../src/server/jarvis/google/google-auth";
import {
  buildRedisKeysForCategories,
  executeSelectiveSystemReset,
  getSystemResetPreview,
  PENDING_SLOT_REDIS_KEYS,
  PROTECTED_PRISMA_DELEGATES,
  PROTECTED_REDIS_KEY_PATTERNS,
  RESET_CATEGORY_KEYS,
} from "../src/server/jarvis/system-reset-service";

describe("JARVIS v8 M4: Selective Factory Reset v8 Hardening", () => {
  it("protects Google OAuth Redis token cache and clears pending-slot keys under chat_proposals", () => {
    assert.ok(
      (PROTECTED_REDIS_KEY_PATTERNS as readonly string[]).includes(
        GOOGLE_ACCESS_TOKEN_CACHE_KEY,
      ),
    );

    const chatOnlyKeys = buildRedisKeysForCategories(["chat_proposals"]);
    for (const slotKey of PENDING_SLOT_REDIS_KEYS) {
      assert.ok(
        chatOnlyKeys.includes(slotKey),
        `Expected chat_proposals reset to clear ${slotKey}`,
      );
    }
    assert.equal(chatOnlyKeys.includes(GOOGLE_ACCESS_TOKEN_CACHE_KEY), false);

    const allKeys = buildRedisKeysForCategories(RESET_CATEGORY_KEYS);
    assert.equal(allKeys.includes(GOOGLE_ACCESS_TOKEN_CACHE_KEY), false);
    assert.equal(allKeys.includes("jarvis:hot:settings:v1"), false);
    assert.equal(allKeys.includes("jarvis:hot:keys:v1"), false);
  });

  it("exposes Google OAuth protection in preview summary and never deletes ProviderSecret, JarvisSettings, or Portfolio CMS", async () => {
    assert.ok(PROTECTED_PRISMA_DELEGATES.includes("providerSecret"));
    assert.ok(PROTECTED_PRISMA_DELEGATES.includes("jarvisSettings"));
    assert.ok(PROTECTED_PRISMA_DELEGATES.includes("project"));

    const zero = {
      count: async () => 0,
      deleteMany: async () => ({ count: 1 }),
      findMany: async () => [],
    };
    let protectedDelegateTouched = false;
    const deletedRedis: string[] = [];

    const mockPrisma = {
      jarvisMessage: zero,
      jarvisProposal: zero,
      personaRule: zero,
      personaConfig: { ...zero, create: async () => ({ id: "v1" }) },
      knowledgeEmbedding: zero,
      trainingArtifact: zero,
      agentFeedback: zero,
      lifeArea: zero,
      lifeGoal: { ...zero, updateMany: async () => ({ count: 0 }) },
      workspaceProject: zero,
      taskSubtask: zero,
      jarvisTask: { ...zero, updateMany: async () => ({ count: 0 }) },
      habitLog: zero,
      habitDefinition: { ...zero, updateMany: async () => ({ count: 0 }) },
      financeEntry: zero,
      financeBudget: zero,
      recurringCommitment: zero,
      jobApplication: zero,
      briefingDispatch: zero,
      scheduleWindow: zero,
      reminder: zero,
      jarvisNotification: zero,
      cronRunLog: zero,
      llmUsageLog: zero,
      resumeDocument: zero,
      providerSecret: {
        deleteMany: async () => {
          protectedDelegateTouched = true;
          return { count: 99 };
        },
      },
      jarvisSettings: {
        deleteMany: async () => {
          protectedDelegateTouched = true;
          return { count: 99 };
        },
      },
      $transaction: async <T>(fn: (tx: unknown) => Promise<T>) =>
        fn(mockPrisma),
    };

    const preview = await getSystemResetPreview(mockPrisma as never);
    assert.ok(
      preview.protectedSummary.some((s) => /google/i.test(s)),
      "Reset preview must inform user that Google OAuth tokens remain protected",
    );

    const receipt = await executeSelectiveSystemReset(
      { categories: [...RESET_CATEGORY_KEYS], confirmText: "RESET" },
      {
        prisma: mockPrisma as never,
        deleteB2: async () => ({ deleted: false }),
        redisDel: async (keys) => {
          deletedRedis.push(...keys);
        },
        revalidatePath: () => {},
      },
    );

    assert.equal(receipt.ok, true);
    assert.equal(protectedDelegateTouched, false);
    assert.ok(deletedRedis.includes("jarvis:pending-slot:web"));
    assert.ok(!deletedRedis.includes(GOOGLE_ACCESS_TOKEN_CACHE_KEY));
  });
});
