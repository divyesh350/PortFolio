/**
 * @file jarvis-operator.test.ts
 * @description Database-free unit tests for JARVIS Operator controls:
 *              proposal creation & idempotent deduplication, single-execution approval
 *              on loan payments and expenses, gym callback gating, empty-profile onboarding
 *              via askUser, morning briefing model failure fallback with zero hardcoded life targets,
 *              and Telegram callback_query authorization/expiry guards.
 *
 * @dependencies
 * - node:test & node:assert
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/jarvis/telegram-webhook.ts
 * - src/server/jarvis/finance-repository.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import "dotenv/config";
import { describe, it } from "node:test";
import assert from "node:assert/strict";
import {
  buildScheduleWindowMessage,
  executeCronDispatcher,
} from "../src/server/jarvis/briefing-dispatcher";
import { resolveActiveAdminNavHref } from "../src/components/admin/admin-nav";
import {
  type ChatServicePrismaClient,
  guardUnverifiedApprovalReply,
  handleTestChatSubmission,
  hasUnverifiedApprovalClaim,
  shouldSkipMemorySearch,
} from "../src/server/jarvis/chat-service";
import { getFinanceSummary } from "../src/server/jarvis/finance-repository";
import {
  invalidateKeysHotCache,
  invalidatePersonaHotCache,
  invalidateProfileHotCache,
  invalidateSettingsHotCache,
  JARVIS_HOT_SETTINGS_KEY,
  loadJarvisTurnHotContext,
} from "../src/server/jarvis/hot-cache";
import { JARVIS_ROLLING_SUMMARY_KEY } from "../src/server/jarvis/graph/rolling-summary";
import { getAllRoutedCandidateCooldownKeys } from "../src/server/jarvis/router/model-factory";
import { getMurfMonthlyUsageRedisKey } from "../src/server/jarvis/voice/tts-router";
import { executeLlmStream } from "../src/server/jarvis/llm-router";
import {
  buildFirecrawlCacheKey,
  scrapeUrlViaFirecrawl,
  searchWebViaFirecrawl,
  truncateFirecrawlMarkdown,
} from "../src/server/jarvis/mcp/firecrawl";
import type {
  HabitDefinitionRecord,
  LifeGoalRecord,
  ScheduleWindowRecord,
} from "../src/server/jarvis/profile-repository";
import {
  approveProposal,
  createProposal,
  type JarvisProposalRecord,
  rejectProposal,
} from "../src/server/jarvis/proposal-repository";
import {
  AI_PROVIDERS,
  getProviderKeyStatus,
} from "../src/server/jarvis/provider-secret-service";
import { handleTelegramWebhookRequest } from "../src/server/jarvis/telegram-webhook";
import { executeToolLoop } from "../src/server/jarvis/tool-orchestrator";
import {
  listAvailableVoices,
  synthesizeSelectedLiveAudio,
  synthesizeSelectedSpeech,
} from "../src/server/jarvis/voice-service";
import {
  DEFAULT_JARVIS_SETTINGS,
  type JarvisSettingsRecord,
} from "../src/server/jarvis/voice-settings-repository";
import type { TaskRecord } from "../src/server/jarvis/task-repository";
import {
  getTodayHabitsOverview,
  type HabitLogRecord,
  normalizeDateToDay,
} from "../src/server/jarvis/habit-repository";
import type { ReminderRecord } from "../src/server/jarvis/reminder-repository";
import type { FinanceEntryRecord } from "../src/server/jarvis/finance-repository";
import { encryptSecret } from "../src/server/crypto/provider-encryption";

function createFakeOperatorPrisma(seed?: {
  goals?: LifeGoalRecord[];
  habits?: HabitDefinitionRecord[];
  scheduleWindows?: ScheduleWindowRecord[];
  secrets?: Array<{
    provider: string;
    ciphertext: string;
    iv: string;
    authTag: string;
    lastFour: string;
  }>;
}) {
  let seq = 1;
  const proposals: JarvisProposalRecord[] = [];
  const financeEntries: FinanceEntryRecord[] = [];
  const habitLogs: HabitLogRecord[] = [];
  const tasks: TaskRecord[] = [];
  const reminders: ReminderRecord[] = [];
  const goals: LifeGoalRecord[] = [...(seed?.goals ?? [])];
  const habitDefinitions: HabitDefinitionRecord[] = [...(seed?.habits ?? [])];
  const scheduleWindows: ScheduleWindowRecord[] = [
    ...(seed?.scheduleWindows ?? []),
  ];
  const messages: Array<{
    id: string;
    role: string;
    content: string;
    metadata?: unknown;
    createdAt: Date;
  }> = [];
  let jarvisSettingsRow: JarvisSettingsRecord | null = null;
  const dispatches: Array<{
    windowId: string;
    dispatchDate: Date;
    payload: string;
  }> = [];
  const secretStore = new Map(
    (seed?.secrets ?? []).map((s) => [s.provider, s]),
  );

  const client: ChatServicePrismaClient & {
    jarvisSettings: {
      findUnique(args: {
        where: { id: string };
      }): Promise<JarvisSettingsRecord | null>;
      upsert(args: {
        where: { id: string };
        update: unknown;
        create: unknown;
      }): Promise<JarvisSettingsRecord>;
    };
    providerSecret: {
      findUnique(args: {
        where: { provider: string };
      }): Promise<{ ciphertext: string; iv: string; authTag: string } | null>;
      findMany(): Promise<
        Array<{
          provider: string;
          lastFour: string | null;
          updatedAt: Date | null;
        }>
      >;
    };
    briefingDispatch: {
      findUnique(args: {
        where: {
          windowId_dispatchDate: { windowId: string; dispatchDate: Date };
        };
      }): Promise<unknown>;
      create(args: {
        data: { windowId: string; dispatchDate: Date; payload: string };
      }): Promise<unknown>;
    };
  } = {
    jarvisSettings: {
      findUnique: async ({ where }) =>
        jarvisSettingsRow && jarvisSettingsRow.id === where.id
          ? jarvisSettingsRow
          : null,
      upsert: async ({ create, update }) => {
        if (jarvisSettingsRow) {
          Object.assign(jarvisSettingsRow, update);
          return jarvisSettingsRow;
        }
        jarvisSettingsRow = {
          ...(create as JarvisSettingsRecord),
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        return jarvisSettingsRow;
      },
    },
    jarvisMessage: {
      findFirst: async () =>
        messages.length > 0 ? messages[messages.length - 1]! : null,
      findMany: async (args) => {
        const take = (args as { take?: number })?.take ?? 10;
        return [...messages].reverse().slice(0, take);
      },
      findUnique: async ({ where }) =>
        messages.find((m) => m.id === where.id) ?? null,
      create: async ({ data }) => {
        const d = data as { role: string; content: string; metadata?: unknown };
        const row = {
          id: `msg_${seq++}`,
          role: d.role,
          content: d.content,
          metadata: d.metadata ?? null,
          createdAt: new Date(),
        };
        messages.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = messages.find((m) => m.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data);
        return row;
      },
    },
    providerSecret: {
      findUnique: async ({ where }) => {
        const w = where as {
          provider?: string;
          tenantId_provider?: { provider?: string };
        };
        const key = w.provider ?? w.tenantId_provider?.provider ?? "";
        const row = secretStore.get(key);
        return row
          ? { ciphertext: row.ciphertext, iv: row.iv, authTag: row.authTag }
          : null;
      },
      findMany: async () =>
        Array.from(secretStore.values()).map((s) => ({
          provider: s.provider,
          lastFour: s.lastFour,
          updatedAt: new Date(),
        })),
    },
    briefingDispatch: {
      findUnique: async ({ where }) =>
        dispatches.find(
          (d) =>
            d.windowId === where.windowId_dispatchDate.windowId &&
            d.dispatchDate.getTime() ===
              where.windowId_dispatchDate.dispatchDate.getTime(),
        ) ?? null,
      create: async ({ data }) => {
        dispatches.push(data);
        return data;
      },
    },
    jarvisProposal: {
      findUnique: async ({ where }) =>
        proposals.find((p) => p.id === where.id) ?? null,
      findFirst: async ({ where }) => {
        const w = where as Record<string, unknown>;
        return (
          proposals.find((p) => {
            if (w.kind && p.kind !== w.kind) return false;
            if (w.payloadHash && p.payloadHash !== w.payloadHash) return false;
            if (w.status && p.status !== w.status) return false;
            const exp = w.expiresAt as { gt?: Date } | undefined;
            if (exp?.gt && p.expiresAt.getTime() <= exp.gt.getTime()) {
              return false;
            }
            return true;
          }) ?? null
        );
      },
      findMany: async (args) => {
        const w = (args.where ?? {}) as Record<string, unknown>;
        return proposals.filter((p) => {
          if (w.status && p.status !== w.status) return false;
          const exp = w.expiresAt as { gt?: Date } | undefined;
          if (exp?.gt && p.expiresAt.getTime() <= exp.gt.getTime()) {
            return false;
          }
          return true;
        });
      },
      create: async ({ data }) => {
        const d = data as Omit<
          JarvisProposalRecord,
          "id" | "resolvedAt" | "createdAt" | "updatedAt"
        >;
        const row: JarvisProposalRecord = {
          id: `prop_${seq++}`,
          ...d,
          resolvedAt: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        proposals.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = proposals.find((p) => p.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      updateMany: async ({ where, data }) => {
        const w = where as Record<string, unknown>;
        const d = data as Record<string, unknown>;
        let count = 0;
        for (const p of proposals) {
          if (w.id && p.id !== w.id) continue;
          if (w.status && p.status !== w.status) continue;
          const exp = w.expiresAt as { gt?: Date; lte?: Date } | undefined;
          if (exp?.gt && p.expiresAt.getTime() <= exp.gt.getTime()) continue;
          if (exp?.lte && p.expiresAt.getTime() > exp.lte.getTime()) continue;
          Object.assign(p, d);
          count++;
        }
        return { count };
      },
    },
    financeEntry: {
      create: async ({ data }) => {
        const d = data as Omit<FinanceEntryRecord, "id">;
        const row: FinanceEntryRecord = {
          id: `fin_${seq++}`,
          voidedAt: null,
          voidReason: null,
          ...d,
        };
        financeEntries.push(row);
        return row;
      },
      findMany: async (args) => {
        const w = ((args as { where?: Record<string, unknown> })?.where ??
          {}) as Record<string, unknown>;
        return financeEntries.filter((e) => {
          if (w.type && e.type !== w.type) return false;
          if ("voidedAt" in w && w.voidedAt === null && e.voidedAt != null) {
            return false;
          }
          const dr = w.date as { gte?: Date; lt?: Date } | undefined;
          if (dr?.gte && e.date < dr.gte) return false;
          if (dr?.lt && e.date >= dr.lt) return false;
          return true;
        });
      },
      findFirst: async (args) => {
        const w = ((args as { where?: Record<string, unknown> })?.where ??
          {}) as Record<string, unknown>;
        return (
          financeEntries.find((e) => {
            if (w.id && e.id !== w.id) return false;
            if ("voidedAt" in w && w.voidedAt === null && e.voidedAt != null) {
              return false;
            }
            return true;
          }) ?? null
        );
      },
      findUnique: async ({ where }) =>
        financeEntries.find((e) => e.id === where.id) ?? null,
      update: async ({ where, data }) => {
        const row = financeEntries.find((e) => e.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data);
        return row;
      },
      updateMany: async ({ where, data }) => {
        const w = where as Record<string, unknown>;
        const d = data as Record<string, unknown>;
        let count = 0;
        for (const e of financeEntries) {
          if (w.id && e.id !== w.id) continue;
          if (w.type && e.type !== w.type) continue;
          if ("voidedAt" in w && w.voidedAt === null && e.voidedAt != null) {
            continue;
          }
          Object.assign(e, d);
          count++;
        }
        return { count };
      },
    },
    habitLog: {
      upsert: async (args) => {
        const a = args as {
          where: { habitName_logDate: { habitName: string; logDate: Date } };
          create: Omit<HabitLogRecord, "id">;
          update: Partial<HabitLogRecord>;
        };
        const existing = habitLogs.find(
          (l) =>
            l.habitName === a.where.habitName_logDate.habitName &&
            l.logDate.getTime() === a.where.habitName_logDate.logDate.getTime(),
        );
        if (existing) {
          Object.assign(existing, a.update);
          return existing;
        }
        const row: HabitLogRecord = { id: `hlog_${seq++}`, ...a.create };
        habitLogs.push(row);
        return row;
      },
      findMany: async (args) => {
        const w = ((args as { where?: Record<string, unknown> })?.where ??
          {}) as Record<string, unknown>;
        return habitLogs.filter((l) => {
          if (typeof w.habitName === "string" && l.habitName !== w.habitName) {
            return false;
          }
          const inList = (w.habitName as { in?: string[] } | undefined)?.in;
          if (Array.isArray(inList) && !inList.includes(l.habitName)) {
            return false;
          }
          if (w.completed !== undefined && l.completed !== w.completed) {
            return false;
          }
          if (w.logDate instanceof Date) {
            return l.logDate.getTime() === w.logDate.getTime();
          }
          const range = w.logDate as { gte?: Date; lte?: Date } | undefined;
          if (range?.gte && l.logDate < range.gte) return false;
          if (range?.lte && l.logDate > range.lte) return false;
          return true;
        });
      },
    },
    jarvisTask: {
      create: async ({ data }) => {
        const d = data as Omit<TaskRecord, "id" | "createdAt" | "updatedAt">;
        const row: TaskRecord = {
          id: `task_${seq++}`,
          ...d,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        tasks.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = tasks.find((t) => t.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
      findFirst: async () => tasks[0] ?? null,
      findMany: async () => [...tasks],
    },
    reminder: {
      create: async ({ data }) => {
        const d = data as Omit<
          ReminderRecord,
          "id" | "createdAt" | "updatedAt"
        >;
        const row: ReminderRecord = {
          id: `rem_${seq++}`,
          ...d,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        reminders.push(row);
        return row;
      },
      findMany: async () => [...reminders],
      findUnique: async ({ where }) =>
        reminders.find((r) => r.id === where.id) ?? null,
      update: async ({ where, data }) => {
        const row = reminders.find((r) => r.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    lifeGoal: {
      findMany: async () => [...goals],
      findFirst: async (args) => {
        const w = (args as { where?: { id?: string; kind?: string } }).where;
        if (w?.id) return goals.find((g) => g.id === w.id) ?? null;
        if (w?.kind) return goals.find((g) => g.kind === w.kind) ?? null;
        return null;
      },
      create: async ({ data }) => {
        const d = data as Omit<
          LifeGoalRecord,
          "id" | "createdAt" | "updatedAt"
        >;
        const row: LifeGoalRecord = {
          id: `goal_${seq++}`,
          ...d,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        goals.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = goals.find((g) => g.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    habitDefinition: {
      findMany: async (args) => {
        const w = (args as { where?: { isActive?: boolean } })?.where;
        return habitDefinitions.filter((h) =>
          w?.isActive !== undefined ? h.isActive === w.isActive : true,
        );
      },
      findFirst: async (args) => {
        const w = (args as { where?: { id?: string } }).where;
        return habitDefinitions.find((h) => h.id === w?.id) ?? null;
      },
      create: async ({ data }) => {
        const d = data as Omit<
          HabitDefinitionRecord,
          "id" | "createdAt" | "updatedAt"
        >;
        const row: HabitDefinitionRecord = {
          id: `hab_${seq++}`,
          ...d,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        habitDefinitions.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = habitDefinitions.find((h) => h.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
    scheduleWindow: {
      findMany: async (args) => {
        const w = (args as { where?: { isActive?: boolean } })?.where;
        return scheduleWindows.filter((sw) =>
          w?.isActive !== undefined ? sw.isActive === w.isActive : true,
        );
      },
      findFirst: async (args) => {
        const w = (args as { where?: { id?: string } }).where;
        return scheduleWindows.find((sw) => sw.id === w?.id) ?? null;
      },
      create: async ({ data }) => {
        const d = data as Omit<
          ScheduleWindowRecord,
          "id" | "createdAt" | "updatedAt"
        >;
        const row: ScheduleWindowRecord = {
          id: `win_${seq++}`,
          ...d,
          createdAt: new Date(),
          updatedAt: new Date(),
        };
        scheduleWindows.push(row);
        return row;
      },
      update: async ({ where, data }) => {
        const row = scheduleWindows.find((sw) => sw.id === where.id);
        if (!row) throw new Error("Not found");
        Object.assign(row, data, { updatedAt: new Date() });
        return row;
      },
    },
  };

  return {
    client,
    proposals,
    financeEntries,
    habitLogs,
    tasks,
    reminders,
    goals,
    habitDefinitions,
    scheduleWindows,
    messages,
    dispatches,
    setVoiceSettings: (next: JarvisSettingsRecord) => {
      jarvisSettingsRow = next;
    },
  };
}

describe("JARVIS Operator: Proposals Gate Money Writes", () => {
  it("keeps finance table unchanged until approve, then unchanged on second approve", async () => {
    const fake = createFakeOperatorPrisma();

    // 1. Tool loop calls logLoanPayment -> must create proposal and NOT write FinanceEntry
    let callIdx = 0;
    const loopResult = await executeToolLoop(
      [{ role: "user", content: "I paid ₹5,000 toward my loan today" }],
      {
        prisma: fake.client,
        definedHabitNames: [],
        completionFn: async () => {
          callIdx++;
          if (callIdx === 1) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc_loan_1",
                  type: "function",
                  function: {
                    name: "logLoanPayment",
                    arguments: JSON.stringify({
                      amountRupees: 5000,
                      notes: "UPI transfer",
                    }),
                  },
                },
              ],
              provider: "groq",
              model: "test-model",
              tier: "reasoning",
              promptTokens: 10,
              completionTokens: 10,
              totalTokens: 20,
              latencyMs: 5,
            };
          }
          return {
            content: "Queued ₹5,000 loan payment for your approval.",
            provider: "groq",
            model: "test-model",
            tier: "reasoning",
            promptTokens: 10,
            completionTokens: 10,
            totalTokens: 20,
            latencyMs: 5,
          };
        },
      },
    );

    assert.strictEqual(loopResult.createdProposals.length, 1);
    assert.strictEqual(
      fake.financeEntries.length,
      0,
      "FinanceEntry must stay empty before approval",
    );

    const firstCreated = loopResult.createdProposals[0];
    assert.ok(firstCreated);
    const proposalId = firstCreated.id;

    // 2. First approve writes exactly one FinanceEntry (500,000 paise = ₹5,000)
    const firstApprove = await approveProposal(proposalId, {
      prisma: fake.client,
    });
    assert.strictEqual(firstApprove.ok, true);
    assert.strictEqual(firstApprove.status, "approved");
    assert.strictEqual(fake.financeEntries.length, 1);
    assert.strictEqual(fake.financeEntries[0]?.type, "loan_payment");
    assert.strictEqual(fake.financeEntries[0]?.amountPaise, 500000);

    // 3. Second approve must be a no-op; finance table stays unchanged
    const secondApprove = await approveProposal(proposalId, {
      prisma: fake.client,
    });
    assert.strictEqual(secondApprove.ok, false);
    assert.strictEqual(secondApprove.status, "already_resolved");
    assert.strictEqual(
      fake.financeEntries.length,
      1,
      "Second approve must NOT write a duplicate FinanceEntry",
    );
  });

  it("deduplicates identical pending proposals and never writes when rejected or expired", async () => {
    const fake = createFakeOperatorPrisma();
    const t0 = new Date("2026-11-25T10:00:00Z");

    const p1 = await createProposal(
      {
        source: "chat",
        kind: "log_expense",
        summary: "Log ₹350 expense: lunch (food)",
        payload: { category: "food", amountRupees: 350, description: "lunch" },
        now: t0,
      },
      fake.client,
    );
    const p2 = await createProposal(
      {
        source: "chat",
        kind: "log_expense",
        summary: "Log ₹350 expense: lunch (food)",
        payload: { description: "lunch", amountRupees: 350, category: "food" },
        now: t0,
      },
      fake.client,
    );

    assert.strictEqual(p1.created, true);
    assert.strictEqual(p2.created, false);
    assert.strictEqual(p1.proposal.id, p2.proposal.id);
    assert.strictEqual(fake.proposals.length, 1);

    // Skip marks rejected and writes nothing
    const skipRes = await rejectProposal(p1.proposal.id, {
      prisma: fake.client,
      now: t0,
    });
    assert.strictEqual(skipRes.ok, true);
    assert.strictEqual(skipRes.status, "rejected");
    assert.strictEqual(fake.financeEntries.length, 0);

    // Expired proposal (>24h later) refuses to execute
    const p3 = await createProposal(
      {
        source: "chat",
        kind: "log_loan_payment",
        summary: "Log ₹2,000 loan payment",
        payload: { amountRupees: 2000 },
        now: t0,
      },
      fake.client,
    );
    const after25Hours = new Date(t0.getTime() + 25 * 60 * 60 * 1000);
    const expiredApprove = await approveProposal(p3.proposal.id, {
      prisma: fake.client,
      now: after25Hours,
    });
    assert.strictEqual(expiredApprove.ok, false);
    assert.strictEqual(expiredApprove.status, "expired");
    assert.strictEqual(fake.financeEntries.length, 0);
  });

  it("reports loan remaining as unset until a loan_principal LifeGoal is stored", async () => {
    const empty = createFakeOperatorPrisma();
    const unsetSummary = await getFinanceSummary(empty.client);
    assert.strictEqual(unsetSummary.loan.isConfigured, false);
    assert.strictEqual(unsetSummary.loan.totalPrincipalRupees, null);
    assert.strictEqual(unsetSummary.loan.remainingBalanceRupees, null);
    assert.strictEqual(unsetSummary.monthly.incomeRupees, null);

    const withGoal = createFakeOperatorPrisma({
      goals: [
        {
          id: "g1",
          title: "Car Loan",
          kind: "loan_principal",
          target: 40000,
          current: null,
          unit: "INR",
          note: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    const configuredSummary = await getFinanceSummary(withGoal.client);
    assert.strictEqual(configuredSummary.loan.isConfigured, true);
    assert.strictEqual(configuredSummary.loan.totalPrincipalRupees, 40000);
    assert.strictEqual(configuredSummary.loan.remainingBalanceRupees, 40000);
  });
});

describe("JARVIS Operator: Gym Cron & Telegram Callback Gating", () => {
  const testSecret = "test-secret-at-least-32-chars-long-for-aes-256-gcm";

  it("does not write a habit log on gym cron until Telegram callback says yes", async () => {
    const origAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;

    const botSecret = encryptSecret("123456:fake-bot-token", testSecret);
    const chatSecret = encryptSecret("777888999", testSecret);
    const webhookSecret = encryptSecret("wh_sec_test_1234", testSecret);

    const fake = createFakeOperatorPrisma({
      habits: [
        {
          id: "hab_gym",
          name: "Gym",
          description: "Strength training",
          targetDays: 4,
          isActive: true,
          sortOrder: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      scheduleWindows: [
        {
          id: "win_gym",
          name: "Gym",
          kind: "gym",
          weekdays: ["Wednesday"],
          startTime: "19:15",
          endTime: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      secrets: [
        { provider: "telegram_bot", ...botSecret },
        { provider: "telegram_chat", ...chatSecret },
        { provider: "telegram_webhook", ...webhookSecret },
      ],
    });

    const sentTelegramPayloads: Array<{ url: string; body: unknown }> = [];
    const fakeFetch = (async (
      url: string | URL | Request,
      init?: RequestInit,
    ) => {
      sentTelegramPayloads.push({
        url: String(url),
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 42 } }),
        { status: 200 },
      );
    }) as typeof fetch;

    try {
      // 1. Run 15-minute cron tick on Wednesday 7:15 PM IST (13:45 UTC)
      const cronRes = await executeCronDispatcher({
        now: new Date("2026-11-25T13:45:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });

      assert.deepStrictEqual(cronRes.briefingsDispatched, ["win_gym"]);
      assert.strictEqual(cronRes.proposalsCreated, 1);
      assert.strictEqual(
        fake.habitLogs.length,
        0,
        "Gym cron MUST NOT write HabitLog automatically",
      );
      assert.strictEqual(fake.proposals.length, 1);
      const firstProposal = fake.proposals[0];
      assert.ok(firstProposal);
      assert.strictEqual(firstProposal.kind, "log_habit");

      // Telegram message has Yes and Not yet buttons
      const sendBody = sentTelegramPayloads[0]?.body as {
        reply_markup: {
          inline_keyboard: Array<
            Array<{ text: string; callback_data: string }>
          >;
        };
      };
      assert.strictEqual(
        sendBody.reply_markup.inline_keyboard[0]?.[0]?.text,
        "Yes",
      );
      assert.strictEqual(
        sendBody.reply_markup.inline_keyboard[0]?.[1]?.text,
        "Not yet",
      );

      const proposalId = firstProposal.id;
      firstProposal.expiresAt = new Date(Date.now() + 3_600_000);

      // 2. Forged callback from unauthorized chat ID does not write
      const forgedReq = new Request(
        "http://localhost:3000/api/telegram/webhook",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": "wh_sec_test_1234",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cb_forged",
              message: { message_id: 42, chat: { id: 111111 } },
              data: `prop:approve:${proposalId}`,
            },
          }),
        },
      );
      const forgedRes = await handleTelegramWebhookRequest(forgedReq, {
        prisma: fake.client,
        fetchImpl: fakeFetch,
      });
      const forgedJson = (await forgedRes.json()) as { ignored?: string };
      assert.strictEqual(forgedJson.ignored, "unauthorized_chat_id");
      assert.strictEqual(fake.habitLogs.length, 0);

      // 3. Valid callback from allowlisted chat ID saying Yes writes HabitLog once
      const yesReq = new Request("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "wh_sec_test_1234",
        },
        body: JSON.stringify({
          callback_query: {
            id: "cb_yes_1",
            message: { message_id: 42, chat: { id: 777888999 } },
            data: `prop:approve:${proposalId}`,
          },
        }),
      });
      const yesRes = await handleTelegramWebhookRequest(yesReq, {
        prisma: fake.client,
        fetchImpl: fakeFetch,
      });
      const yesJson = (await yesRes.json()) as { ok: boolean; status: string };
      assert.strictEqual(yesJson.ok, true);
      assert.strictEqual(yesJson.status, "approved");
      assert.strictEqual(fake.habitLogs.length, 1);
      assert.strictEqual(fake.habitLogs[0]?.habitName, "Gym");
      assert.strictEqual(fake.habitLogs[0]?.completed, true);

      // 4. Late / duplicate callback does not write again
      const lateReq = new Request(
        "http://localhost:3000/api/telegram/webhook",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": "wh_sec_test_1234",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cb_yes_2",
              message: { message_id: 42, chat: { id: 777888999 } },
              data: `prop:approve:${proposalId}`,
            },
          }),
        },
      );
      const lateRes = await handleTelegramWebhookRequest(lateReq, {
        prisma: fake.client,
        fetchImpl: fakeFetch,
      });
      const lateJson = (await lateRes.json()) as { status: string };
      assert.strictEqual(lateJson.status, "already_resolved");
      assert.strictEqual(fake.habitLogs.length, 1);
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });

  it("sends schedule window without inventing any habit or proposal when no habits exist", async () => {
    const origAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;
    const botSecret = encryptSecret("123456:fake-bot-token", testSecret);
    const chatSecret = encryptSecret("777888999", testSecret);

    const fake = createFakeOperatorPrisma({
      scheduleWindows: [
        {
          id: "win_gym",
          name: "Gym",
          kind: "custom",
          weekdays: ["Wednesday"],
          startTime: "19:15",
          endTime: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      secrets: [
        { provider: "telegram_bot", ...botSecret },
        { provider: "telegram_chat", ...chatSecret },
      ],
    });

    const sentTexts: string[] = [];
    const fakeFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentTexts.push(String(body.text || ""));
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 55 } }),
        {
          status: 200,
        },
      );
    }) as typeof fetch;

    try {
      const res = await executeCronDispatcher({
        now: new Date("2026-11-25T13:45:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });

      assert.deepStrictEqual(res.briefingsDispatched, ["win_gym"]);
      assert.strictEqual(res.proposalsCreated, 0);
      assert.strictEqual(fake.habitLogs.length, 0);
      assert.strictEqual(fake.habitDefinitions.length, 0);
      assert.ok(sentTexts[0]?.includes("Gym"));
      assert.ok(sentTexts[0]?.includes("19:15 IST"));
      assert.strictEqual(sentTexts[0]?.includes("Did you complete"), false);
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });

  it("handles Telegram 'Not yet' gym callback without writing HabitLog, and handles opt choice taps", async () => {
    const origAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;

    const botSecret = encryptSecret("123456:fake-bot-token", testSecret);
    const chatSecret = encryptSecret("777888999", testSecret);
    const webhookSecret = encryptSecret("wh_sec_test_1234", testSecret);

    const fake = createFakeOperatorPrisma({
      habits: [
        {
          id: "hab_gym",
          name: "Gym",
          description: null,
          targetDays: 4,
          isActive: true,
          sortOrder: 0,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      scheduleWindows: [
        {
          id: "win_gym",
          name: "Gym",
          kind: "gym",
          weekdays: ["Wednesday"],
          startTime: "19:15",
          endTime: null,
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      secrets: [
        { provider: "telegram_bot", ...botSecret },
        { provider: "telegram_chat", ...chatSecret },
        { provider: "telegram_webhook", ...webhookSecret },
      ],
    });

    const fakeFetch = (async () =>
      new Response(JSON.stringify({ ok: true, result: { message_id: 99 } }), {
        status: 200,
      })) as typeof fetch;

    try {
      await executeCronDispatcher({
        now: new Date("2026-11-25T13:45:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });

      const firstGymProposal = fake.proposals[0];
      assert.ok(firstGymProposal);
      const proposalId = firstGymProposal.id;
      firstGymProposal.expiresAt = new Date(Date.now() + 3_600_000);

      // Tap "Not yet" -> prop:reject:<id>
      const notYetReq = new Request(
        "http://localhost:3000/api/telegram/webhook",
        {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": "wh_sec_test_1234",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cb_not_yet",
              message: { message_id: 99, chat: { id: 777888999 } },
              data: `prop:reject:${proposalId}`,
            },
          }),
        },
      );
      const notYetRes = await handleTelegramWebhookRequest(notYetReq, {
        prisma: fake.client,
        fetchImpl: fakeFetch,
      });
      const notYetJson = (await notYetRes.json()) as { status: string };
      assert.strictEqual(notYetJson.status, "rejected");
      assert.strictEqual(fake.habitLogs.length, 0);

      // Choice button tap: opt:<messageId>:<idx>
      let answeredAt: string | undefined;
      const submittedReplies: string[] = [];
      const optReq = new Request("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "wh_sec_test_1234",
        },
        body: JSON.stringify({
          callback_query: {
            id: "cb_opt_1",
            message: { message_id: 100, chat: { id: 777888999 } },
            data: "opt:msg_q_1:1",
          },
        }),
      });

      const optRes = await handleTelegramWebhookRequest(optReq, {
        prisma: fake.client,
        fetchImpl: fakeFetch,
        getMessageByIdFn: async (id) =>
          id === "msg_q_1"
            ? {
                id: "msg_q_1",
                role: "assistant",
                content: "Pick your monthly income goal:",
                metadata: {
                  question: {
                    text: "Pick your monthly income goal:",
                    options: ["₹40,000", "₹60,000"],
                    answeredAt,
                  },
                },
                createdAt: new Date(),
              }
            : null,
        markAnsweredFn: async () => {
          answeredAt = new Date().toISOString();
        },
        submitChatFn: async (text) => {
          submittedReplies.push(text);
          return {
            reply: `Saved ${text}`,
            assistantMessageId: "msg_next",
            provider: "groq",
            model: "test",
            latencyMs: 5,
            extractedFacts: [],
            retrievedMemories: [],
          };
        },
      });

      const optJson = (await optRes.json()) as {
        ok: boolean;
        selected?: string;
      };
      assert.strictEqual(optJson.ok, true);
      assert.strictEqual(optJson.selected, "₹60,000");
      assert.deepStrictEqual(submittedReplies, ["₹60,000"]);

      // Second tap on same option button must be ignored as stale
      const optReplay = await handleTelegramWebhookRequest(
        new Request("http://localhost:3000/api/telegram/webhook", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "x-telegram-bot-api-secret-token": "wh_sec_test_1234",
          },
          body: JSON.stringify({
            callback_query: {
              id: "cb_opt_2",
              message: { message_id: 100, chat: { id: 777888999 } },
              data: "opt:msg_q_1:1",
            },
          }),
        }),
        {
          prisma: fake.client,
          fetchImpl: fakeFetch,
          getMessageByIdFn: async () => ({
            id: "msg_q_1",
            role: "assistant",
            content: "Pick your monthly income goal:",
            metadata: {
              question: {
                text: "Pick your monthly income goal:",
                options: ["₹40,000", "₹60,000"],
                answeredAt,
              },
            },
            createdAt: new Date(),
          }),
          markAnsweredFn: async () => {},
          submitChatFn: async (text) => {
            submittedReplies.push(text);
            throw new Error("Should not replay");
          },
        },
      );
      const replayJson = (await optReplay.json()) as { ignored?: string };
      assert.strictEqual(replayJson.ignored, "stale_question_callback");
      assert.strictEqual(submittedReplies.length, 1);
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });
});

describe("JARVIS Operator: Prompt-Driven ScheduleWindows & Rail Active Resolution", () => {
  const testSecret = "test-secret-at-least-32-chars-long-for-aes-256-gcm";

  it("fires only a custom 19:15 Tuesday window and never fires morning or Sunday briefings", async () => {
    const origAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;

    const botSecret = encryptSecret("123456:fake-bot-token", testSecret);
    const chatSecret = encryptSecret("777888999", testSecret);

    const fake = createFakeOperatorPrisma({
      scheduleWindows: [
        {
          id: "win_tue_custom",
          name: "Portfolio Polish",
          kind: "custom",
          weekdays: ["Tuesday"],
          startTime: "19:15",
          endTime: "20:30",
          isActive: true,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
      secrets: [
        { provider: "telegram_bot", ...botSecret },
        { provider: "telegram_chat", ...chatSecret },
      ],
    });

    const sentPayloads: string[] = [];
    const fakeFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentPayloads.push(String(body.text || ""));
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 77 } }),
        {
          status: 200,
        },
      );
    }) as typeof fetch;

    try {
      // 1. Tuesday 19:15 IST (13:45 UTC) -> fires ONLY custom window
      const tueRes = await executeCronDispatcher({
        now: new Date("2026-11-24T13:45:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });

      assert.deepStrictEqual(tueRes.briefingsDispatched, ["win_tue_custom"]);
      assert.strictEqual(sentPayloads.length, 1);
      assert.ok(sentPayloads[0]?.includes("Portfolio Polish"));
      assert.ok(sentPayloads[0]?.includes("Tuesday"));
      assert.ok(sentPayloads[0]?.includes("19:15 – 20:30 IST"));
      assert.strictEqual(sentPayloads[0]?.includes("Morning Briefing"), false);
      assert.strictEqual(
        sentPayloads[0]?.includes("Sunday Weekly Review"),
        false,
      );

      // 2. Retry inside the same 15 minutes (19:20 IST) -> does not send twice
      const retryRes = await executeCronDispatcher({
        now: new Date("2026-11-24T13:50:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });
      assert.strictEqual(retryRes.briefingsDispatched.length, 0);
      assert.strictEqual(sentPayloads.length, 1);

      // 3. Morning 07:30 IST & Sunday 18:00 IST with only that Tuesday window -> send nothing
      const morningTick = await executeCronDispatcher({
        now: new Date("2026-11-25T02:00:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });
      const sundayTick = await executeCronDispatcher({
        now: new Date("2026-11-29T12:30:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });
      assert.strictEqual(morningTick.briefingsDispatched.length, 0);
      assert.strictEqual(sundayTick.briefingsDispatched.length, 0);
      assert.strictEqual(sentPayloads.length, 1);

      const firstWindow = fake.scheduleWindows[0];
      assert.ok(firstWindow);
      const formatted = buildScheduleWindowMessage(firstWindow);
      const forbidden = [
        "66,000",
        "66000",
        "28,000",
        "28000",
        "50,000",
        "50000",
        "21:15",
        "23:15",
        "Spoken English",
        "Bengaluru",
        "Morning Briefing",
        "Sunday Weekly Review",
      ];
      for (const token of forbidden) {
        assert.strictEqual(
          formatted.includes(token),
          false,
          `Schedule message must not contain hardcoded token "${token}"`,
        );
      }
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });

  it("sends nothing across any time of day when ScheduleWindow table is empty", async () => {
    const origAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;
    const botSecret = encryptSecret("123456:fake-bot-token", testSecret);
    const chatSecret = encryptSecret("777888999", testSecret);

    const fake = createFakeOperatorPrisma({
      secrets: [
        { provider: "telegram_bot", ...botSecret },
        { provider: "telegram_chat", ...chatSecret },
      ],
    });

    let fetchCalls = 0;
    const fakeFetch = (async () => {
      fetchCalls++;
      return new Response(JSON.stringify({ ok: true }), { status: 200 });
    }) as typeof fetch;

    try {
      const timestamps = [
        "2026-11-25T02:00:00.000Z", // 07:30 IST
        "2026-11-25T13:45:00.000Z", // 19:15 IST
        "2026-11-25T15:45:00.000Z", // 21:15 IST
        "2026-11-29T12:30:00.000Z", // Sunday 18:00 IST
      ];

      for (const ts of timestamps) {
        const res = await executeCronDispatcher({
          now: new Date(ts),
          prisma: fake.client,
          skipReminders: true,
          fetchImpl: fakeFetch,
        });
        assert.strictEqual(res.briefingsDispatched.length, 0);
        assert.strictEqual(res.proposalsCreated, 0);
      }
      assert.strictEqual(fetchCalls, 0);
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });

  it("saves a custom schedule window via setScheduleWindow in chat and fires it on the tick", async () => {
    const origAuth = process.env.AUTH_SECRET;
    process.env.AUTH_SECRET = testSecret;
    const botSecret = encryptSecret("123456:fake-bot-token", testSecret);
    const chatSecret = encryptSecret("777888999", testSecret);

    const fake = createFakeOperatorPrisma({
      secrets: [
        { provider: "telegram_bot", ...botSecret },
        { provider: "telegram_chat", ...chatSecret },
      ],
    });

    let hop = 0;
    await executeToolLoop(
      [{ role: "user", content: "Set Sunday review at 18:00 on Sunday" }],
      {
        hasUserAnswer: true,
        prisma: fake.client,
        definedHabitNames: [],
        completionFn: async () => {
          hop++;
          if (hop === 1) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc_sched_1",
                  type: "function",
                  function: {
                    name: "setScheduleWindow",
                    arguments: JSON.stringify({
                      name: "Sunday review",
                      weekdays: ["Sunday"],
                      startTime: "18:00",
                    }),
                  },
                },
              ],
              provider: "gemini",
              model: "test",
              tier: "reasoning",
              promptTokens: 10,
              completionTokens: 10,
              totalTokens: 20,
              latencyMs: 5,
            };
          }
          return {
            content: "Saved Sunday review for Sunday at 18:00 IST.",
            provider: "gemini",
            model: "test",
            tier: "reasoning",
            promptTokens: 10,
            completionTokens: 10,
            totalTokens: 20,
            latencyMs: 5,
          };
        },
      },
    );

    assert.strictEqual(fake.scheduleWindows.length, 1);
    assert.strictEqual(fake.scheduleWindows[0]?.name, "Sunday review");
    assert.strictEqual(fake.scheduleWindows[0]?.kind, "custom");

    const sentTexts: string[] = [];
    const fakeFetch = (async (
      _url: string | URL | Request,
      init?: RequestInit,
    ) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      sentTexts.push(String(body.text || ""));
      return new Response(
        JSON.stringify({ ok: true, result: { message_id: 88 } }),
        {
          status: 200,
        },
      );
    }) as typeof fetch;

    try {
      // Sunday 18:00 IST (12:30 UTC) -> fires the chat-saved window
      const res = await executeCronDispatcher({
        now: new Date("2026-11-29T12:30:00.000Z"),
        prisma: fake.client,
        skipReminders: true,
        fetchImpl: fakeFetch,
      });
      const savedWin = fake.scheduleWindows[0];
      assert.ok(savedWin);
      assert.deepStrictEqual(res.briefingsDispatched, [savedWin.id]);
      assert.ok(sentTexts[0]?.includes("Sunday review"));
      assert.ok(sentTexts[0]?.includes("Sunday"));
      assert.ok(sentTexts[0]?.includes("18:00 IST"));
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });

  it("highlights only the longest matching rail href so Finance never leaves Center active", () => {
    assert.strictEqual(resolveActiveAdminNavHref("/admin"), "/admin");
    assert.strictEqual(resolveActiveAdminNavHref("/admin/"), "/admin");
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/projects"),
      "/admin/projects",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/jarvis"),
      "/admin/jarvis",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/finance"),
      "/admin/finance",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/goals"),
      "/admin/goals",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/workspace"),
      "/admin/workspace",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/habits"),
      "/admin/habits",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/career"),
      "/admin/career",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/brain"),
      "/admin/brain",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/settings"),
      "/admin/settings",
    );
    assert.strictEqual(
      resolveActiveAdminNavHref("/admin/preferences"),
      "/admin/preferences",
    );
    assert.strictEqual(resolveActiveAdminNavHref("/admin/unknown"), null);
  });
});

describe("JARVIS Operator: Empty Profile Onboarding via askUser", () => {
  it("produces an askUser question on empty profile and writes a goal only after an answer", async () => {
    const fake = createFakeOperatorPrisma();

    // 1. Empty profile without user answer: saveLifeGoal is blocked, askUser returns options
    let hop = 0;
    const askResult = await executeToolLoop(
      [{ role: "user", content: "Start setup" }],
      {
        hasUserAnswer: false,
        prisma: fake.client,
        definedHabitNames: [],
        completionFn: async () => {
          hop++;
          if (hop === 1) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc_blocked",
                  type: "function",
                  function: {
                    name: "saveLifeGoal",
                    arguments: JSON.stringify({
                      kind: "loan_principal",
                      title: "Loan Principal",
                      target: 66000,
                      unit: "INR",
                    }),
                  },
                },
                {
                  id: "tc_ask",
                  type: "function",
                  function: {
                    name: "askUser",
                    arguments: JSON.stringify({
                      question: "What is your total loan principal?",
                      options: ["₹30,000", "₹50,000", "No active loan"],
                      topic: "loan_principal",
                    }),
                  },
                },
              ],
              provider: "gemini",
              model: "test",
              tier: "reasoning",
              promptTokens: 10,
              completionTokens: 10,
              totalTokens: 20,
              latencyMs: 5,
            };
          }
          throw new Error("Should pause immediately after askUser");
        },
      },
    );

    assert.strictEqual(
      fake.goals.length,
      0,
      "Must NOT write any goal before user chooses an option or types an answer",
    );
    assert.ok(askResult.pendingQuestion !== null);
    assert.strictEqual(
      askResult.pendingQuestion!.question,
      "What is your total loan principal?",
    );
    assert.deepStrictEqual(askResult.pendingQuestion!.options, [
      "₹30,000",
      "₹50,000",
      "No active loan",
    ]);

    // 2. User chooses "₹50,000" -> saveLifeGoal stores the unset goal
    let hop2 = 0;
    await executeToolLoop([{ role: "user", content: "₹50,000" }], {
      hasUserAnswer: true,
      prisma: fake.client,
      definedHabitNames: [],
      completionFn: async () => {
        hop2++;
        if (hop2 === 1) {
          return {
            content: "",
            toolCalls: [
              {
                id: "tc_save",
                type: "function",
                function: {
                  name: "saveLifeGoal",
                  arguments: JSON.stringify({
                    kind: "loan_principal",
                    title: "Loan Principal",
                    target: 50000,
                    unit: "INR",
                  }),
                },
              },
            ],
            provider: "gemini",
            model: "test",
            tier: "reasoning",
            promptTokens: 10,
            completionTokens: 10,
            totalTokens: 20,
            latencyMs: 5,
          };
        }
        return {
          content: "Saved your ₹50,000 loan principal.",
          provider: "gemini",
          model: "test",
          tier: "reasoning",
          promptTokens: 10,
          completionTokens: 10,
          totalTokens: 20,
          latencyMs: 5,
        };
      },
    });

    assert.strictEqual(fake.goals.length, 1);
    assert.strictEqual(fake.goals[0]?.target, 50000);

    // 3. Changing an already-stored goal creates an update_goal proposal instead of overwriting
    let hop3 = 0;
    const changeRes = await executeToolLoop(
      [{ role: "user", content: "Change my loan principal to ₹45,000" }],
      {
        hasUserAnswer: true,
        prisma: fake.client,
        definedHabitNames: [],
        completionFn: async () => {
          hop3++;
          if (hop3 === 1) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc_change",
                  type: "function",
                  function: {
                    name: "saveLifeGoal",
                    arguments: JSON.stringify({
                      kind: "loan_principal",
                      title: "Loan Principal",
                      target: 45000,
                      unit: "INR",
                    }),
                  },
                },
              ],
              provider: "gemini",
              model: "test",
              tier: "reasoning",
              promptTokens: 10,
              completionTokens: 10,
              totalTokens: 20,
              latencyMs: 5,
            };
          }
          return {
            content: "Proposed updating your loan principal to ₹45,000.",
            provider: "gemini",
            model: "test",
            tier: "reasoning",
            promptTokens: 10,
            completionTokens: 10,
            totalTokens: 20,
            latencyMs: 5,
          };
        },
      },
    );

    assert.strictEqual(changeRes.createdProposals.length, 1);
    const createdProp = changeRes.createdProposals[0];
    assert.ok(createdProp);
    assert.strictEqual(createdProp.kind, "update_goal");
    assert.strictEqual(
      fake.goals[0]?.target,
      50000,
      "Stored goal must remain 50000 until proposal is approved",
    );

    await approveProposal(createdProp.id, {
      prisma: fake.client,
    });
    assert.strictEqual(fake.goals[0]?.target, 45000);
  });
});

describe("JARVIS v2 Phase 1: Void Exclusion, Approval Intercept & Anti-Hallucination Guard", () => {
  const defaultPersonaStub = async () => ({
    id: "p1",
    version: 1,
    systemPrompt: "Test JARVIS persona",
    changeSummary: "Test",
    isActive: true,
    createdAt: new Date(),
  });

  it("excludes voided FinanceEntry rows from totals and resets loan payments inside transaction", async () => {
    const fake = createFakeOperatorPrisma({
      goals: [
        {
          id: "g_loan",
          title: "Loan Principal",
          kind: "loan_principal",
          target: 50000,
          current: null,
          unit: "INR",
          note: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });

    const e1 = await fake.client.financeEntry.create({
      data: {
        type: "loan_payment",
        amount: 0,
        amountPaise: 1000000,
        category: "loan",
        description: "Payment 1",
        date: new Date(),
      },
    });
    await fake.client.financeEntry.create({
      data: {
        type: "loan_payment",
        amount: 0,
        amountPaise: 500000,
        category: "loan",
        description: "Payment 2",
        date: new Date(),
      },
    });

    const beforeVoid = await getFinanceSummary(fake.client);
    assert.strictEqual(beforeVoid.loan.totalPaidRupees, 15000);
    assert.strictEqual(beforeVoid.loan.remainingBalanceRupees, 35000);

    // Queue and approve void_finance_entry for e1
    const voidProp = await createProposal(
      {
        source: "chat",
        kind: "void_finance_entry",
        summary: "Void duplicate ₹10,000 payment",
        payload: { entryId: e1.id, reason: "Duplicate entry" },
      },
      fake.client,
    );
    const voidRes = await approveProposal(voidProp.proposal.id, {
      prisma: fake.client,
    });
    assert.strictEqual(voidRes.ok, true);
    assert.strictEqual(
      fake.financeEntries.length,
      2,
      "Must soft-void without negative compensating rows",
    );
    assert.ok(fake.financeEntries[0]!.voidedAt instanceof Date);

    const afterSingleVoid = await getFinanceSummary(fake.client);
    assert.strictEqual(afterSingleVoid.loan.totalPaidRupees, 5000);
    assert.strictEqual(afterSingleVoid.loan.remainingBalanceRupees, 45000);
    assert.strictEqual(afterSingleVoid.recentEntries.length, 1);

    // Queue and approve reset_loan_payments
    const resetProp = await createProposal(
      {
        source: "chat",
        kind: "reset_loan_payments",
        summary: "Reset all recorded loan payments",
        payload: { reason: "Fresh start" },
      },
      fake.client,
    );
    const resetRes = await approveProposal(resetProp.proposal.id, {
      prisma: fake.client,
    });
    assert.strictEqual(resetRes.ok, true);
    assert.strictEqual(resetRes.updatedTotals?.paidPaise, 0);
    assert.strictEqual(resetRes.updatedTotals?.remainingPaise, 5000000);

    const afterReset = await getFinanceSummary(fake.client);
    assert.strictEqual(afterReset.loan.totalPaidRupees, 0);
    assert.strictEqual(afterReset.loan.remainingBalanceRupees, 50000);
  });

  it("intercepts single pending proposal on 'yes', skips LLM, and returns finance mutatedDomain + summary", async () => {
    const fake = createFakeOperatorPrisma({
      goals: [
        {
          id: "g_loan",
          title: "Loan Principal",
          kind: "loan_principal",
          target: 60000,
          current: null,
          unit: "INR",
          note: null,
          createdAt: new Date(),
          updatedAt: new Date(),
        },
      ],
    });
    await fake.client.financeEntry.create({
      data: {
        type: "loan_payment",
        amount: 0,
        amountPaise: 1500000,
        category: "loan",
        description: "Initial payment",
        date: new Date(),
      },
    });
    await createProposal(
      {
        source: "chat",
        kind: "reset_loan_payments",
        summary: "Reset recorded loan payments",
        payload: { reason: "Wrong baseline" },
      },
      fake.client,
    );

    let llmCalled = false;
    const chatRes = await handleTestChatSubmission("yes", {
      prisma: fake.client,
      getActivePersonaFn: defaultPersonaStub,
      searchSimilarMemoryFn: async () => [],
      skipFactExtraction: true,
      completionFn: async () => {
        llmCalled = true;
        throw new Error("LLM must be skipped for single-proposal intercept");
      },
    });

    assert.strictEqual(llmCalled, false);
    assert.strictEqual(chatRes.provider, "system");
    assert.deepStrictEqual(chatRes.mutatedDomains, ["finance"]);
    assert.strictEqual(chatRes.financeSummary?.loan.totalPaidRupees, 0);
    assert.strictEqual(
      chatRes.financeSummary?.loan.remainingBalanceRupees,
      60000,
    );
    assert.ok(chatRes.reply.includes("₹0"));
  });

  it("refuses auto-approval when multiple proposals are pending and lists them", async () => {
    const fake = createFakeOperatorPrisma();
    await createProposal(
      {
        source: "chat",
        kind: "log_expense",
        summary: "Log ₹200 coffee",
        payload: { amountRupees: 200, category: "food", description: "coffee" },
      },
      fake.client,
    );
    await createProposal(
      {
        source: "chat",
        kind: "log_loan_payment",
        summary: "Log ₹3,000 loan payment",
        payload: { amountRupees: 3000 },
      },
      fake.client,
    );

    const res = await handleTestChatSubmission("Approve", {
      prisma: fake.client,
      getActivePersonaFn: defaultPersonaStub,
      searchSimilarMemoryFn: async () => [],
      skipFactExtraction: true,
      completionFn: async () => {
        throw new Error("LLM must not run on multi-proposal refusal");
      },
    });

    assert.strictEqual(fake.financeEntries.length, 0);
    assert.deepStrictEqual(res.mutatedDomains, []);
    assert.ok(res.reply.includes("Log ₹200 coffee"));
    assert.ok(res.reply.includes("Log ₹3,000 loan payment"));
    assert.strictEqual(
      fake.proposals.every((p) => p.status === "pending"),
      true,
    );
  });

  it("treats 'yes' as askUser answer rather than proposal approval when an open question exists", async () => {
    const fake = createFakeOperatorPrisma();
    await createProposal(
      {
        source: "chat",
        kind: "log_expense",
        summary: "Log ₹500 lunch",
        payload: { amountRupees: 500, category: "food", description: "lunch" },
      },
      fake.client,
    );
    await fake.client.jarvisMessage.create({
      data: {
        role: "assistant",
        content: "Do you want to track a Gym habit?",
        metadata: {
          question: {
            text: "Do you want to track a Gym habit?",
            options: ["Yes", "Not now"],
            topic: "habits",
          },
        },
      },
    });

    let llmCalled = false;
    const res = await handleTestChatSubmission("yes", {
      prisma: fake.client,
      getActivePersonaFn: defaultPersonaStub,
      searchSimilarMemoryFn: async () => [],
      skipFactExtraction: true,
      completionFn: async () => {
        llmCalled = true;
        return {
          content: "Got it, we can add Gym when you are ready.",
          provider: "groq",
          model: "test",
          tier: "reasoning",
          promptTokens: 5,
          completionTokens: 5,
          totalTokens: 10,
          latencyMs: 5,
        };
      },
    });

    assert.strictEqual(llmCalled, true);
    assert.strictEqual(fake.financeEntries.length, 0);
    assert.strictEqual(fake.proposals[0]!.status, "pending");
    assert.ok(res.reply.includes("Got it"));
  });

  it("strips unverified approval claims when model hallucinates approval without executeProposal", async () => {
    assert.strictEqual(
      hasUnverifiedApprovalClaim("✅ Approved! Loan payments reset to ₹0."),
      true,
    );
    assert.strictEqual(
      hasUnverifiedApprovalClaim(
        "I queued a loan payment proposal for your approval. Nothing reset yet.",
      ),
      false,
    );
    assert.strictEqual(
      guardUnverifiedApprovalReply("✅ Approved!", false).includes(
        "No proposal was approved",
      ),
      true,
    );

    const fake = createFakeOperatorPrisma();
    const res = await handleTestChatSubmission("Mark my loan reset done", {
      prisma: fake.client,
      getActivePersonaFn: defaultPersonaStub,
      searchSimilarMemoryFn: async () => [],
      skipFactExtraction: true,
      completionFn: async () => ({
        content: "✅ Approved! Your loan payments have been reset to ₹0.",
        provider: "groq",
        model: "test",
        tier: "reasoning",
        promptTokens: 5,
        completionTokens: 5,
        totalTokens: 10,
        latencyMs: 5,
      }),
    });

    assert.strictEqual(res.reply.includes("✅ Approved"), false);
    assert.ok(res.reply.includes("No proposal was approved"));
  });
});

describe("JARVIS v2 Phase 2 & 3: Firecrawl MCP & Voice Fallback", () => {
  it("caches Firecrawl search in Redis for 15m, truncates markdown to 6,000 chars, and surfaces keyless errors cleanly", async () => {
    const truncated = truncateFirecrawlMarkdown("a".repeat(8000));
    assert.strictEqual(truncated.truncated, true);
    assert.ok(truncated.text.length <= 6000);

    const store = new Map<string, { value: string; ex?: number }>();
    const fakeRedis = {
      get: async <T>(key: string) => (store.get(key)?.value as T) ?? null,
      set: async (key: string, value: string, opts?: { ex?: number }) => {
        store.set(key, { value, ex: opts?.ex });
        return "OK";
      },
    };

    let remoteCalls = 0;
    const first = await searchWebViaFirecrawl("Next.js 16 proxy", 3, {
      resolveApiKey: async () => null,
      getRedis: async () => fakeRedis as never,
      callRemoteTool: async () => {
        remoteCalls++;
        return { isError: false, text: "Result 1" };
      },
    });
    assert.strictEqual(first.ok, true);
    assert.strictEqual(first.cached, false);
    assert.strictEqual(remoteCalls, 1);

    const expectedKey = buildFirecrawlCacheKey("firecrawl_search", {
      query: "Next.js 16 proxy",
      limit: 3,
    });
    assert.strictEqual(store.get(expectedKey)?.ex, 900);

    const second = await searchWebViaFirecrawl("Next.js 16 proxy", 3, {
      resolveApiKey: async () => null,
      getRedis: async () => fakeRedis as never,
      callRemoteTool: async () => {
        remoteCalls++;
        return { isError: false, text: "Should not run" };
      },
    });
    assert.strictEqual(second.ok, true);
    assert.strictEqual(second.cached, true);
    assert.strictEqual(remoteCalls, 1);

    // Rate-limit / auth failure surfaces as { ok: false, error }, never throws
    const rateLimited = await scrapeUrlViaFirecrawl("https://example.com", {
      resolveApiKey: async () => null,
      getRedis: async () => null,
      callRemoteTool: async () => {
        throw new Error("HTTP 429 rate limit exceeded");
      },
    });
    assert.strictEqual(rateLimited.ok, false);
    assert.ok(rateLimited.error?.includes("429"));
  });

  it("keeps murf & firecrawl outside AI_PROVIDERS, merges Falcon 2.1 voices, and falls back to Edge on 401/429", async () => {
    assert.strictEqual(AI_PROVIDERS.includes("murf" as never), false);
    assert.strictEqual(AI_PROVIDERS.includes("firecrawl" as never), false);

    const origAuth = process.env.AUTH_SECRET;
    const testSecret = "test-secret-at-least-32-chars-long-for-aes-256-gcm";
    process.env.AUTH_SECRET = testSecret;
    const encMurf = encryptSecret("murf_test_key_1234", testSecret);
    const encBot = encryptSecret("123456:fake-bot-token", testSecret);
    const encChat = encryptSecret("777888999", testSecret);
    const encWh = encryptSecret("wh_sec_test_1234", testSecret);

    const fake = createFakeOperatorPrisma({
      secrets: [
        { provider: "murf", ...encMurf },
        { provider: "telegram_bot", ...encBot },
        { provider: "telegram_chat", ...encChat },
        { provider: "telegram_webhook", ...encWh },
      ],
    });
    fake.setVoiceSettings({
      id: "default",
      activeVoiceProvider: "murf",
      activeVoiceId: "Gordon",
      voiceCallAutoSend: true,
      modelPreferences: null,
      orchestrationMode: "auto",
      maxParallelAgents: 4,
      ragTopK: 4,
      murfMonthlyCharCap: 100000,
      reserveMurfForLiveCall: false,
      pairedEdgeVoiceId: "en-US-ChristopherNeural",
    });

    try {
      const statuses = await getProviderKeyStatus(fake.client);
      assert.strictEqual(statuses.length, 4);

      const voices = await listAvailableVoices({
        prisma: fake.client,
        getRedis: async () => null,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify([
              {
                voiceId: "custom_falcon_1",
                displayName: "Jarvis Custom",
                locale: "en-IN",
                gender: "Male",
              },
            ]),
            { status: 200 },
          )) as typeof fetch,
      });
      assert.ok(voices.some((v) => v.name === "Jarvis Custom"));
      assert.ok(voices.some((v) => v.name === "Gordon"));
      assert.ok(voices.some((v) => v.provider === "edge"));

      // Murf returns 429 -> sets cooldown:murf:tts and falls back to Edge MP3
      let cooldownRecorded = false;
      const mp3Res = await synthesizeSelectedSpeech("System online.", {
        prisma: fake.client,
        isCoolingDownFn: async () => false,
        setCooldownFn: async (provider, model) => {
          if (provider === "murf" && model === "tts") {
            cooldownRecorded = true;
          }
        },
        fetchImpl: (async () =>
          new Response("rate limited", { status: 429 })) as typeof fetch,
        edgeSynthesizeFn: async () => Buffer.from("EDGE_MP3_BYTES"),
      });
      assert.strictEqual(cooldownRecorded, true);
      assert.strictEqual(mp3Res.provider, "edge");
      assert.strictEqual(mp3Res.buffer.toString(), "EDGE_MP3_BYTES");

      // Murf returns 401 -> also triggers cooldown:murf:tts and Edge fallback
      let unauthorizedCooldown = false;
      const unauthRes = await synthesizeSelectedLiveAudio("System online.", {
        prisma: fake.client,
        isCoolingDownFn: async () => false,
        setCooldownFn: async (provider, model) => {
          if (provider === "murf" && model === "tts") {
            unauthorizedCooldown = true;
          }
        },
        fetchImpl: (async () =>
          new Response("unauthorized", { status: 401 })) as typeof fetch,
        edgeSynthesizeFn: async () => Buffer.from("EDGE_FALLBACK"),
      });
      assert.strictEqual(unauthorizedCooldown, true);
      assert.strictEqual(unauthRes.provider, "edge");

      // Live call MP3 stream works when Murf Falcon 2.1 succeeds
      let capturedUrl = "";
      let capturedApiKey = "";
      let capturedAccept: string | undefined;
      let capturedBody: Record<string, unknown> = {};
      const murfRes = await synthesizeSelectedLiveAudio("System online.", {
        prisma: fake.client,
        isCoolingDownFn: async () => false,
        fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
          capturedUrl = String(url);
          const hdrs = (init?.headers ?? {}) as Record<string, string>;
          capturedApiKey = hdrs["api-key"] || "";
          capturedAccept = hdrs.Accept ?? hdrs.accept;
          capturedBody = JSON.parse(String(init?.body || "{}")) as Record<
            string,
            unknown
          >;
          return new Response(new Uint8Array([1, 2, 3, 4]), {
            status: 200,
          });
        }) as typeof fetch,
        edgeSynthesizeFn: async () => Buffer.from("EDGE_MP3_BYTES"),
      });
      assert.strictEqual(
        capturedUrl,
        "https://global.api.murf.ai/v1/speech/stream",
      );
      assert.strictEqual(capturedApiKey, "murf_test_key_1234");
      assert.strictEqual(capturedAccept, undefined);
      assert.strictEqual(capturedBody.model, "falcon-2.1");
      assert.strictEqual(capturedBody.format, "MP3");
      assert.strictEqual(capturedBody.sampleRate, 24000);
      assert.strictEqual(capturedBody.voiceId, "Gordon");
      assert.strictEqual(murfRes.provider, "murf");
      assert.strictEqual(murfRes.format, "mp3");

      // Telegram "reply in voice" routes through selected Murf voice + passes short caption
      let sentCaption: string | undefined;
      let sentAudioText = "";
      const tgReq = new Request("http://localhost:3000/api/telegram/webhook", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "x-telegram-bot-api-secret-token": "wh_sec_test_1234",
        },
        body: JSON.stringify({
          message: {
            chat: { id: 777888999 },
            text: "Brief status reply in voice please",
          },
        }),
      });
      await handleTelegramWebhookRequest(tgReq, {
        prisma: fake.client,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ ok: true, result: { message_id: 1 } }),
            {
              status: 200,
            },
          )) as typeof fetch,
        submitChatFn: async () => ({
          reply: "All systems nominal today.",
          assistantMessageId: "msg_tg_1",
          provider: "groq",
          model: "test",
          latencyMs: 5,
          extractedFacts: [],
          retrievedMemories: [],
        }),
        synthesizeVoiceFn: async () => ({
          buffer: Buffer.from("SELECTED_VOICE_MP3"),
          provider: "murf",
          voiceId: "Gordon",
        }),
        sendVoiceFn: async (_chatId, buf, caption) => {
          sentAudioText = buf.toString();
          sentCaption = caption;
          return { ok: true, messageId: 2 };
        },
      });
      assert.strictEqual(sentAudioText, "SELECTED_VOICE_MP3");
      assert.strictEqual(sentCaption, "All systems nominal today.");

      // ScheduleWindow.voiceBriefing sends audio ONLY when flag is true
      let briefingVoiceCalls = 0;
      const cronFake = createFakeOperatorPrisma({
        scheduleWindows: [
          {
            id: "win_text_only",
            name: "Standup",
            kind: "custom",
            weekdays: ["Wednesday"],
            startTime: "19:15",
            endTime: null,
            voiceBriefing: false,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
          {
            id: "win_voice_briefing",
            name: "Evening Audio",
            kind: "custom",
            weekdays: ["Wednesday"],
            startTime: "19:15",
            endTime: null,
            voiceBriefing: true,
            isActive: true,
            createdAt: new Date(),
            updatedAt: new Date(),
          },
        ],
        secrets: [
          { provider: "telegram_bot", ...encBot },
          { provider: "telegram_chat", ...encChat },
        ],
      });
      await executeCronDispatcher({
        now: new Date("2026-11-25T13:45:00.000Z"),
        prisma: cronFake.client,
        skipReminders: true,
        fetchImpl: (async () =>
          new Response(
            JSON.stringify({ ok: true, result: { message_id: 9 } }),
            {
              status: 200,
            },
          )) as typeof fetch,
        synthesizeVoiceFn: async () => ({
          buffer: Buffer.from("BRIEFING_VOICE"),
          provider: "murf",
          voiceId: "Gordon",
        }),
        sendVoiceFn: async () => {
          briefingVoiceCalls++;
          return { ok: true, messageId: 10 };
        },
      });
      assert.strictEqual(briefingVoiceCalls, 1);
    } finally {
      if (origAuth !== undefined) process.env.AUTH_SECRET = origAuth;
      else delete process.env.AUTH_SECRET;
    }
  });

  it("loads hot context in one Redis MGET, avoids logging secrets, and invalidates on mutation helpers", async () => {
    const store = new Map<string, unknown>();
    let mgetCount = 0;
    let dbReads = 0;
    const logs: string[] = [];

    const origLog = console.log;
    const origWarn = console.warn;
    console.log = (...args: unknown[]) => logs.push(args.map(String).join(" "));
    console.warn = (...args: unknown[]) =>
      logs.push(args.map(String).join(" "));

    const fakeRedis = {
      mget: async <T extends unknown[]>(...keys: string[]) => {
        mgetCount++;
        return keys.map((k) => store.get(k) ?? null) as T;
      },
      set: async (key: string, value: unknown) => {
        store.set(key, JSON.stringify(value));
        return "OK";
      },
      del: async (...keys: string[]) => {
        let count = 0;
        for (const k of keys) {
          if (store.delete(k)) count++;
        }
        return count;
      },
    };

    try {
      const loaders = {
        redis: fakeRedis,
        loadPersona: async () => {
          dbReads++;
          return {
            id: "persona_1",
            version: 1,
            systemPrompt: "You are JARVIS.",
            changeSummary: "Initial",
            isActive: true,
            createdAt: new Date("2026-11-25T00:00:00Z"),
          };
        },
        loadProfile: async () => {
          dbReads++;
          return {
            goals: [],
            habits: [],
            scheduleWindows: [],
            isEmpty: false,
            missingSlots: [],
            debtPaidPaise: 500000,
            debtRemainingPaise: 1500000,
            debtPrincipalPaise: 2000000,
            percentPaid: 25,
            loanConfigured: true,
          };
        },
        loadKeys: async () => {
          dbReads++;
          return {
            groq: "gsk_super_secret_do_not_log",
            gemini: null,
            mistral: null,
            openrouter: null,
            murf: "murf_super_secret",
            firecrawl: null,
          };
        },
      };

      const missRes = await loadJarvisTurnHotContext(loaders);
      assert.strictEqual(missRes.cacheStatus, "miss");
      assert.strictEqual(mgetCount, 1);
      assert.strictEqual(dbReads, 3);
      assert.strictEqual(missRes.compactProfile.debtPaidPaise, 500000);
      assert.strictEqual(missRes.compactProfile.debtRemainingPaise, 1500000);

      const hitRes = await loadJarvisTurnHotContext(loaders);
      assert.strictEqual(hitRes.cacheStatus, "hit");
      assert.strictEqual(mgetCount, 2);
      assert.strictEqual(dbReads, 3);
      assert.strictEqual(
        hitRes.providerKeys.groq,
        "gsk_super_secret_do_not_log",
      );

      await invalidateProfileHotCache(fakeRedis);
      const partialRes = await loadJarvisTurnHotContext(loaders);
      assert.strictEqual(partialRes.cacheStatus, "partial");
      assert.strictEqual(dbReads, 4);

      await invalidatePersonaHotCache(fakeRedis);
      await invalidateKeysHotCache(fakeRedis);
      const afterClearRes = await loadJarvisTurnHotContext(loaders);
      assert.strictEqual(afterClearRes.cacheStatus, "partial");

      const allLogOutput = logs.join("\n");
      assert.ok(!allLogOutput.includes("gsk_super_secret_do_not_log"));
      assert.ok(!allLogOutput.includes("murf_super_secret"));
    } finally {
      console.log = origLog;
      console.warn = origWarn;
    }
  });

  it("skips semantic memory lookup on short commands, bare affirmatives, and single-proposal matches", async () => {
    const fake = createFakeOperatorPrisma();
    await fake.client.jarvisProposal.create({
      data: {
        source: "chat",
        kind: "loan_payment",
        summary: "Record loan payment of Rs. 20000",
        payload: { amountRupees: 20000 },
        payloadHash: "hash_skip_1",
        status: "pending",
        expiresAt: new Date(Date.now() + 3600_000),
      },
    });

    assert.strictEqual(shouldSkipMemorySearch("how much loan left", []), true);
    assert.strictEqual(shouldSkipMemorySearch("yes", []), true);
    assert.strictEqual(
      shouldSkipMemorySearch("Please confirm that 20000 loan payment now", [
        {
          id: "prop_1",
          kind: "loan_payment",
          summary: "Record loan payment of Rs. 20000",
        },
      ]),
      true,
    );
    assert.strictEqual(
      shouldSkipMemorySearch(
        "What did we discuss last week regarding career interviews?",
        [],
      ),
      false,
    );

    const localPersonaStub = async () => ({
      id: "persona_skip_test",
      version: 1,
      systemPrompt: "You are JARVIS.",
      changeSummary: "stub",
      isActive: true,
      createdAt: new Date(),
    });

    let memoryCalls = 0;
    await handleTestChatSubmission("check my loan balance", {
      prisma: fake.client,
      skipFactExtraction: true,
      getActivePersonaFn: localPersonaStub,
      searchSimilarMemoryFn: async () => {
        memoryCalls++;
        return [];
      },
      completionFn: async () => ({
        content: "Loan summary checked.",
        provider: "groq",
        model: "llama-3.3-70b-versatile",
        tier: "fast",
        promptTokens: 5,
        completionTokens: 5,
        totalTokens: 10,
        latencyMs: 12,
      }),
    });
    assert.strictEqual(memoryCalls, 0);

    await handleTestChatSubmission(
      "Explain our long term career strategy for Germany roles",
      {
        prisma: fake.client,
        skipFactExtraction: true,
        getActivePersonaFn: localPersonaStub,
        searchSimilarMemoryFn: async () => {
          memoryCalls++;
          return [];
        },
        completionFn: async () => ({
          content: "Long term strategy reviewed.",
          provider: "gemini",
          model: "gemini-2.5-flash",
          tier: "reasoning",
          promptTokens: 5,
          completionTokens: 5,
          totalTokens: 10,
          latencyMs: 25,
        }),
      },
    );
    assert.strictEqual(memoryCalls, 1);
  });

  it("streams LLM text and tool-call delta chunks cleanly and surfaces Firecrawl latency", async () => {
    const streamedTokens: string[] = [];
    const streamRes = await executeLlmStream(
      {
        tier: "fast",
        resolvedKeys: {
          groq: "gsk_stream_test_1234",
          gemini: null,
          mistral: null,
          openrouter: null,
        },
        messages: [{ role: "user", content: "Check weather" }],
      },
      {
        onToken: (delta) => streamedTokens.push(delta),
        createStream: async () => {
          async function* mockChunks() {
            yield {
              choices: [{ delta: { content: "Checking " } }],
            };
            yield {
              choices: [
                {
                  delta: {
                    content: "now.",
                    tool_calls: [
                      {
                        index: 0,
                        id: "call_fc_1",
                        function: { name: "webSearch", arguments: '{"query":' },
                      },
                    ],
                  },
                },
              ],
            };
            yield {
              choices: [
                {
                  delta: {
                    tool_calls: [
                      {
                        index: 0,
                        function: { arguments: '"Bengaluru news"}' },
                      },
                    ],
                  },
                },
              ],
              usage: {
                prompt_tokens: 10,
                completion_tokens: 8,
                total_tokens: 18,
              },
            };
          }
          return mockChunks() as never;
        },
      },
    );

    assert.strictEqual(streamedTokens.join(""), "Checking now.");
    assert.strictEqual(streamRes.content, "Checking now.");
    assert.strictEqual(streamRes.toolCalls?.[0]?.function.name, "webSearch");
    assert.strictEqual(
      streamRes.toolCalls?.[0]?.function.arguments,
      '{"query":"Bengaluru news"}',
    );

    const fcRes = await searchWebViaFirecrawl("test", 3, {
      getRedis: async () => null,
      resolveApiKey: async () => null,
      callRemoteTool: async () => ({ text: "Live snippet", isError: false }),
    });
    assert.strictEqual(fcRes.ok, true);
    assert.strictEqual(typeof fcRes.latencyMs, "number");

    const started: string[] = [];
    const finished: Array<{ name: string; latencyMs: number; ok: boolean }> =
      [];
    const fake = createFakeOperatorPrisma();
    let hop = 0;
    const loopRes = await executeToolLoop(
      [{ role: "user", content: "Create task Buy cables" }],
      {
        prisma: fake.client,
        definedHabitNames: [],
        streamHooks: {
          onToolStart: (name) => started.push(name),
          onToolDone: (name, latencyMs, ok) =>
            finished.push({ name, latencyMs, ok }),
        },
        streamCompletionFn: async () => {
          hop++;
          if (hop === 1) {
            return {
              content: "",
              toolCalls: [
                {
                  id: "tc_task_1",
                  type: "function",
                  function: {
                    name: "createTask",
                    arguments: JSON.stringify({ title: "Buy cables" }),
                  },
                },
              ],
              provider: "groq",
              model: "test",
              tier: "fast",
              promptTokens: 1,
              completionTokens: 1,
              totalTokens: 2,
              latencyMs: 5,
            };
          }
          return {
            content: "Task added.",
            provider: "groq",
            model: "test",
            tier: "fast",
            promptTokens: 1,
            completionTokens: 1,
            totalTokens: 2,
            latencyMs: 5,
          };
        },
      },
    );

    assert.deepStrictEqual(started, ["createTask"]);
    assert.strictEqual(finished.length, 1);
    assert.strictEqual(finished[0]!.ok, true);
    assert.strictEqual(typeof finished[0]!.latencyMs, "number");
    assert.strictEqual(typeof loopRes.executedTools[0]?.latencyMs, "number");
  });

  it("hydrates settings, rolling summary, Murf usage/cooldown, and model cooldownMap in one MGET", async () => {
    const store = new Map<string, unknown>();
    let requestedKeys: string[] = [];
    let settingsLoads = 0;

    store.set(
      JARVIS_ROLLING_SUMMARY_KEY,
      "User: Checked gym\nJARVIS: Logged Gym.",
    );
    store.set(getMurfMonthlyUsageRedisKey(), 14250);
    store.set("cooldown:murf:tts", "1");
    store.set("cooldown:groq:qwen/qwen3.8-27b", "1");

    const fakeRedis = {
      mget: async <T extends unknown[]>(...keys: string[]) => {
        requestedKeys = keys;
        return keys.map((k) => store.get(k) ?? null) as T;
      },
      set: async (key: string, value: unknown) => {
        store.set(key, JSON.stringify(value));
        return "OK";
      },
      del: async (...keys: string[]) => {
        let count = 0;
        for (const k of keys) {
          if (store.delete(k)) count++;
        }
        return count;
      },
    };

    const hotOpts = {
      redis: fakeRedis,
      loadPersona: async () => ({
        id: "persona_1",
        version: 1,
        systemPrompt: "You are JARVIS.",
        changeSummary: "Initial",
        isActive: true,
        createdAt: new Date("2026-11-25T00:00:00Z"),
      }),
      loadProfile: async () => ({
        goals: [],
        habits: [],
        scheduleWindows: [],
        isEmpty: false,
        missingSlots: [],
        debtPaidPaise: 0,
        debtRemainingPaise: null,
        debtPrincipalPaise: null,
        percentPaid: null,
        loanConfigured: false,
      }),
      loadKeys: async () => ({
        groq: "gsk_test",
        gemini: null,
        mistral: null,
        openrouter: null,
        murf: "murf_test",
        firecrawl: null,
      }),
      loadSettings: async () => {
        settingsLoads++;
        return {
          ...DEFAULT_JARVIS_SETTINGS,
          activeVoiceProvider: "murf" as const,
          activeVoiceId: "Gordon",
        };
      },
    };

    const first = await loadJarvisTurnHotContext(hotOpts);
    assert.strictEqual(settingsLoads, 1);
    assert.ok(requestedKeys.includes(JARVIS_HOT_SETTINGS_KEY));
    assert.ok(requestedKeys.includes(JARVIS_ROLLING_SUMMARY_KEY));
    for (const cooldownKey of getAllRoutedCandidateCooldownKeys()) {
      assert.ok(requestedKeys.includes(cooldownKey));
    }
    assert.strictEqual(first.settings.activeVoiceProvider, "murf");
    assert.strictEqual(
      first.rollingSummary,
      "User: Checked gym\nJARVIS: Logged Gym.",
    );
    assert.strictEqual(first.murfUsageChars, 14250);
    assert.strictEqual(first.murfCoolingDown, true);
    assert.strictEqual(
      first.cooldownMap?.["cooldown:groq:qwen/qwen3.8-27b"],
      true,
    );

    const second = await loadJarvisTurnHotContext(hotOpts);
    assert.strictEqual(second.cacheStatus, "hit");
    assert.strictEqual(settingsLoads, 1);

    await invalidateSettingsHotCache(fakeRedis);
    const third = await loadJarvisTurnHotContext(hotOpts);
    assert.strictEqual(third.cacheStatus, "partial");
    assert.strictEqual(settingsLoads, 2);
  });

  it("batches getTodayHabitsOverview into a single habitLog.findMany query without N+1 loops", async () => {
    const today = normalizeDateToDay(new Date());
    const yesterday = new Date(today);
    yesterday.setUTCDate(yesterday.getUTCDate() - 1);
    const twoDaysAgo = new Date(today);
    twoDaysAgo.setUTCDate(twoDaysAgo.getUTCDate() - 2);

    let habitLogFindManyCalls = 0;
    const fake = createFakeOperatorPrisma({
      habits: [
        {
          id: "h1",
          name: "Gym",
          description: null,
          targetDays: 6,
          isActive: true,
          sortOrder: 0,
          createdAt: today,
          updatedAt: today,
        },
        {
          id: "h2",
          name: "Reading",
          description: null,
          targetDays: 7,
          isActive: true,
          sortOrder: 1,
          createdAt: today,
          updatedAt: today,
        },
      ],
    });
    const baseFindMany = fake.client.habitLog.findMany;
    fake.habitLogs.push(
      {
        id: "hl_1",
        habitName: "Gym",
        logDate: today,
        date: today,
        completed: true,
        notes: "Legs",
      },
      {
        id: "hl_2",
        habitName: "Gym",
        logDate: yesterday,
        date: yesterday,
        completed: true,
        notes: null,
      },
      {
        id: "hl_3",
        habitName: "Reading",
        logDate: yesterday,
        date: yesterday,
        completed: true,
        notes: null,
      },
      {
        id: "hl_4",
        habitName: "Reading",
        logDate: twoDaysAgo,
        date: twoDaysAgo,
        completed: true,
        notes: null,
      },
    );

    const countingPrisma = {
      ...fake.client,
      habitLog: {
        ...fake.client.habitLog,
        findMany: async (args?: unknown) => {
          habitLogFindManyCalls++;
          return baseFindMany(args);
        },
      },
    };

    const overview = await getTodayHabitsOverview(countingPrisma as never);
    assert.strictEqual(habitLogFindManyCalls, 1);
    assert.strictEqual(overview.length, 2);
    const gym = overview.find((h) => h.name === "Gym");
    const reading = overview.find((h) => h.name === "Reading");
    assert.strictEqual(gym?.completedToday, true);
    assert.strictEqual(gym?.streak, 2);
    assert.strictEqual(gym?.notes, "Legs");
    assert.strictEqual(reading?.completedToday, false);
    assert.strictEqual(reading?.streak, 2);
  });
});
