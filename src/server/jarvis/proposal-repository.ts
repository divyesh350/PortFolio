/**
 * @file proposal-repository.ts
 * @description Data access and execution engine for JARVIS JarvisProposal records.
 *              Gates money writes (expenses, loan payments), goal changes, gym check-ins,
 *              and cron-suggested tasks/reminders behind explicit user approval.
 *
 * @responsibilities
 * - Create deduplicated pending proposals (1 pending row per kind + canonical payloadHash, 24h TTL).
 * - Never execute proposal payload at insert time.
 * - Atomically claim and execute approved proposals exactly once.
 * - Reject skipped proposals and expire stale proposals (> 24h) without writing data.
 * - Support injectable Prisma client for database-free unit tests.
 *
 * @dependencies
 * - node:crypto: SHA-256 payload hashing
 * - src/server/db/prisma.ts: Prisma client
 * - src/server/jarvis/task-repository.ts
 * - src/server/jarvis/habit-repository.ts
 * - src/server/jarvis/reminder-repository.ts
 * - src/server/jarvis/finance-repository.ts
 * - src/server/jarvis/profile-repository.ts
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/jarvis/telegram-webhook.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import crypto from "node:crypto";
import { getPrisma } from "@/server/db/prisma";
import {
  computeLoanTotalsInTx,
  logExpenseEntry,
  logLoanPaymentEntry,
  resetLoanPaymentsInTx,
  voidFinanceEntryInTx,
  type FinancePrismaClient,
  type LoanTotalsSnapshot,
} from "./finance-repository";
import { logHabitEntry, type HabitPrismaClient } from "./habit-repository";
import {
  upsertHabitDefinition,
  upsertLifeGoal,
  upsertScheduleWindow,
  type ProfilePrismaClient,
} from "./profile-repository";
import {
  createReminder,
  type ReminderPrismaClient,
  type ReminderRecurrence,
} from "./reminder-repository";
import {
  createTask,
  parseTaskDueDate,
  type TaskPrismaClient,
} from "./task-repository";
import type { ProjectTag } from "./categories";

async function executeGoalBlueprintProposal(
  payload: Record<string, unknown>,
  tx: ProposalPrismaClient,
): Promise<unknown> {
  const { approveGoalBlueprintPayload } =
    await import("./life-os/goal-blueprint-executor");
  return approveGoalBlueprintPayload(payload, tx);
}

export const PROPOSAL_SOURCES = ["schedule", "chat"] as const;
export type ProposalSource = (typeof PROPOSAL_SOURCES)[number];

export const PROPOSAL_KINDS = [
  "create_task",
  "log_habit",
  "create_reminder",
  "log_expense",
  "log_loan_payment",
  "void_finance_entry",
  "reset_loan_payments",
  "update_goal",
  "goal_blueprint",
  "delete_calendar_event",
  "browser_apply_plan",
  "browser_apply_submit",
] as const;
export type ProposalKind = (typeof PROPOSAL_KINDS)[number];

export type MutatedDomain =
  "finance" | "habits" | "tasks" | "goals" | "reminders";

/**
 * Maps a resolved proposal kind (and optional payload) to the UI domains it mutates.
 */
export function mapProposalToDomains(
  kind: string,
  payload?: Record<string, unknown> | null,
): MutatedDomain[] {
  switch (kind) {
    case "log_expense":
    case "log_loan_payment":
    case "void_finance_entry":
    case "reset_loan_payments":
      return ["finance"];
    case "log_habit":
      return ["habits"];
    case "create_task":
      return ["tasks"];
    case "create_reminder":
    case "delete_calendar_event":
      return ["reminders"];
    case "goal_blueprint":
      return ["goals", "tasks", "habits"];
    case "update_goal": {
      const targetType = String(payload?.targetType || "goal");
      if (targetType === "habit") return ["goals", "habits"];
      if (targetType === "goal") return ["goals", "finance"];
      return ["goals"];
    }
    default:
      return [];
  }
}

export const PROPOSAL_STATUSES = [
  "pending",
  "approved",
  "rejected",
  "expired",
] as const;
export type ProposalStatus = (typeof PROPOSAL_STATUSES)[number];

export const PROPOSAL_TTL_MS = 24 * 60 * 60 * 1000;

export interface JarvisProposalRecord {
  id: string;
  source: string;
  kind: string;
  summary: string;
  payload: unknown;
  payloadHash: string;
  status: string;
  expiresAt: Date;
  resolvedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ProposalStore {
  findUnique(args: {
    where: { id: string };
  }): Promise<JarvisProposalRecord | null>;
  findFirst(args: { where: unknown }): Promise<JarvisProposalRecord | null>;
  findMany(args: {
    where?: unknown;
    orderBy?: unknown;
    take?: number;
  }): Promise<JarvisProposalRecord[]>;
  create(args: { data: unknown }): Promise<JarvisProposalRecord>;
  update(args: {
    where: { id: string };
    data: unknown;
  }): Promise<JarvisProposalRecord>;
  updateMany(args: {
    where: unknown;
    data: unknown;
  }): Promise<{ count: number }>;
}

export interface ProposalPrismaClient
  extends
    ProfilePrismaClient,
    FinancePrismaClient,
    HabitPrismaClient,
    TaskPrismaClient,
    ReminderPrismaClient {
  jarvisProposal: ProposalStore;
  $transaction?: <T>(
    fn: (tx: ProposalPrismaClient) => Promise<T>,
  ) => Promise<T>;
}

/**
 * Produces deterministic canonical JSON for consistent payload hashing.
 */
export function canonicalizeJson(value: unknown): string {
  if (value === null || value === undefined) return "null";
  if (typeof value !== "object") return JSON.stringify(value);
  if (Array.isArray(value)) {
    return `[${value.map((v) => canonicalizeJson(v)).join(",")}]`;
  }
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries
    .map(([k, v]) => `${JSON.stringify(k)}:${canonicalizeJson(v)}`)
    .join(",")}}`;
}

/**
 * Computes SHA-256 hash of proposal kind + canonical payload.
 */
export function computeProposalHash(
  kind: ProposalKind,
  payload: Record<string, unknown>,
): string {
  return crypto
    .createHash("sha256")
    .update(`${kind}:${canonicalizeJson(payload)}`)
    .digest("hex");
}

/**
 * Marks overdue pending proposals as expired so they are never sent or approved late.
 */
export async function expireStaleProposals(
  now: Date = new Date(),
  client?: ProposalPrismaClient,
): Promise<number> {
  const prisma = client ?? (getPrisma() as unknown as ProposalPrismaClient);
  const res = await prisma.jarvisProposal.updateMany({
    where: {
      status: "pending",
      expiresAt: { lte: now },
    },
    data: {
      status: "expired",
      resolvedAt: now,
      updatedAt: now,
    },
  });
  return res.count;
}

/**
 * Inserts a pending proposal with 24h expiry, deduplicating on (kind, payloadHash).
 * Never executes any side effect at creation time.
 */
export async function createProposal(
  input: {
    source: ProposalSource;
    kind: ProposalKind;
    summary: string;
    payload: Record<string, unknown>;
    now?: Date;
    ttlMs?: number;
  },
  client?: ProposalPrismaClient,
): Promise<{ proposal: JarvisProposalRecord; created: boolean }> {
  const now = input.now ?? new Date();
  const ttlMs = input.ttlMs ?? PROPOSAL_TTL_MS;
  const prisma = client ?? (getPrisma() as unknown as ProposalPrismaClient);

  await expireStaleProposals(now, prisma);

  const payloadHash = computeProposalHash(input.kind, input.payload);
  const existing = await prisma.jarvisProposal.findFirst({
    where: {
      kind: input.kind,
      payloadHash,
      status: "pending",
      expiresAt: { gt: now },
    },
  });

  if (existing) {
    return { proposal: existing, created: false };
  }

  const expiresAt = new Date(now.getTime() + ttlMs);
  try {
    const created = await prisma.jarvisProposal.create({
      data: {
        source: input.source,
        kind: input.kind,
        summary: input.summary.trim(),
        payload: input.payload,
        payloadHash,
        status: "pending",
        expiresAt,
      },
    });
    return { proposal: created, created: true };
  } catch (err: unknown) {
    const code = (err as { code?: string })?.code;
    if (code === "P2002") {
      const raced = await prisma.jarvisProposal.findFirst({
        where: {
          kind: input.kind,
          payloadHash,
          status: "pending",
        },
      });
      if (raced) {
        return { proposal: raced, created: false };
      }
    }
    throw err;
  }
}

/**
 * Lists active unexpired pending proposals for Center queue or dispatch checks.
 */
export async function listPendingProposals(
  client?: ProposalPrismaClient,
  now: Date = new Date(),
  limit = 20,
): Promise<JarvisProposalRecord[]> {
  const prisma = client ?? (getPrisma() as unknown as ProposalPrismaClient);
  const [, rows] = await Promise.all([
    expireStaleProposals(now, prisma),
    prisma.jarvisProposal.findMany({
      where: {
        status: "pending",
        expiresAt: { gt: now },
      },
      orderBy: { createdAt: "asc" },
      take: limit,
    }),
  ]);

  return rows;
}

async function executeProposalPayload(
  proposal: JarvisProposalRecord,
  tx: ProposalPrismaClient,
): Promise<unknown> {
  const payload = (proposal.payload ?? {}) as Record<string, unknown>;

  switch (proposal.kind as ProposalKind) {
    case "create_task": {
      return createTask(
        {
          title: String(payload.title || proposal.summary),
          description:
            typeof payload.description === "string"
              ? payload.description
              : undefined,
          priority:
            (payload.priority as "low" | "medium" | "high" | "urgent") ||
            "medium",
          projectTag: (payload.projectTag as ProjectTag) || "personal",
          dueDate:
            typeof payload.dueDate === "string"
              ? parseTaskDueDate(payload.dueDate)
              : undefined,
        },
        tx,
      );
    }

    case "log_habit": {
      const dateStr =
        typeof payload.date === "string" ? payload.date : undefined;
      const date = dateStr ? new Date(`${dateStr}T12:00:00+05:30`) : undefined;
      return logHabitEntry(
        {
          habitName: String(payload.habitName || ""),
          completed:
            typeof payload.completed === "boolean" ? payload.completed : true,
          notes: typeof payload.notes === "string" ? payload.notes : undefined,
          date,
        },
        tx,
      );
    }

    case "create_reminder": {
      return createReminder(
        {
          message: String(payload.message || proposal.summary),
          triggerAt: String(payload.triggerAt || new Date().toISOString()),
          recurrence:
            (payload.recurrence as ReminderRecurrence | undefined) ?? "once",
          source: typeof payload.source === "string" ? payload.source : "ai",
          category:
            typeof payload.category === "string" ? payload.category : "general",
          relatedTaskId:
            typeof payload.relatedTaskId === "string"
              ? payload.relatedTaskId
              : null,
          relatedHabitName:
            typeof payload.relatedHabitName === "string"
              ? payload.relatedHabitName
              : null,
        },
        tx,
      );
    }

    case "log_expense": {
      return logExpenseEntry(
        {
          amountRupees: Number(payload.amountRupees),
          category: String(payload.category || "general"),
          description: String(payload.description || proposal.summary),
        },
        tx,
      );
    }

    case "log_loan_payment": {
      return logLoanPaymentEntry(
        {
          amountRupees: Number(payload.amountRupees),
          notes: typeof payload.notes === "string" ? payload.notes : undefined,
        },
        tx,
      );
    }

    case "void_finance_entry": {
      return voidFinanceEntryInTx(
        tx,
        String(payload.entryId || ""),
        typeof payload.reason === "string" ? payload.reason : proposal.summary,
      );
    }

    case "reset_loan_payments": {
      return resetLoanPaymentsInTx(
        tx,
        typeof payload.reason === "string" ? payload.reason : proposal.summary,
      );
    }

    case "goal_blueprint": {
      return executeGoalBlueprintProposal(payload, tx);
    }

    case "delete_calendar_event": {
      const { executeApprovedDeleteCalendarEvent } =
        await import("./google/calendar-service");
      return executeApprovedDeleteCalendarEvent(
        {
          eventId: String(payload.eventId || ""),
          calendarId:
            typeof payload.calendarId === "string"
              ? payload.calendarId
              : "primary",
        },
        { prisma: tx as never },
      );
    }

    case "update_goal": {
      const targetType = String(payload.targetType || "goal");
      if (targetType === "habit") {
        return upsertHabitDefinition(
          {
            name: String(payload.name || ""),
            description:
              typeof payload.description === "string"
                ? payload.description
                : undefined,
            targetDays:
              typeof payload.targetDays === "number"
                ? payload.targetDays
                : undefined,
            isActive:
              typeof payload.isActive === "boolean"
                ? payload.isActive
                : undefined,
          },
          tx,
        );
      }

      if (targetType === "schedule") {
        return upsertScheduleWindow(
          {
            name: String(payload.name || ""),
            kind: String(payload.kind || "custom"),
            weekdays: Array.isArray(payload.weekdays)
              ? payload.weekdays.map(String)
              : [],
            startTime: String(payload.startTime || ""),
            endTime:
              typeof payload.endTime === "string" ? payload.endTime : null,
            isActive:
              typeof payload.isActive === "boolean"
                ? payload.isActive
                : undefined,
          },
          tx,
        );
      }

      if (targetType === "life_os_goal" && typeof payload.id === "string") {
        const { updateLifeOsGoal } = await import("./life-os/life-os-service");
        return updateLifeOsGoal(
          payload.id,
          {
            ...(typeof payload.title === "string"
              ? { title: payload.title }
              : {}),
            ...(payload.target !== undefined
              ? {
                  target:
                    typeof payload.target === "number" ? payload.target : null,
                }
              : {}),
            ...(payload.targetDate !== undefined
              ? {
                  targetDate:
                    typeof payload.targetDate === "string"
                      ? payload.targetDate
                      : null,
                }
              : {}),
            ...(typeof payload.status === "string"
              ? {
                  status: payload.status as
                    "active" | "on_track" | "at_risk" | "paused" | "completed",
                }
              : {}),
            ...(payload.current !== undefined
              ? {
                  current:
                    typeof payload.current === "number"
                      ? payload.current
                      : null,
                }
              : {}),
          },
          tx as never,
        );
      }

      return upsertLifeGoal(
        {
          id: typeof payload.id === "string" ? payload.id : undefined,
          title: String(payload.title || proposal.summary),
          kind: String(payload.kind || "custom"),
          target:
            typeof payload.target === "number" ? payload.target : undefined,
          current:
            typeof payload.current === "number" ? payload.current : undefined,
          unit: typeof payload.unit === "string" ? payload.unit : undefined,
          note: typeof payload.note === "string" ? payload.note : undefined,
        },
        tx,
      );
    }

    case "browser_apply_plan": {
      const { createQueuedBrowserSession } =
        await import("./browser/session-service");
      return createQueuedBrowserSession(payload, proposal.id, tx as never);
    }

    case "browser_apply_submit": {
      const { markBrowserSubmitApproved } =
        await import("./browser/session-service");
      return markBrowserSubmitApproved(payload, tx as never);
    }

    default:
      throw new Error(`Unsupported proposal kind: "${proposal.kind}".`);
  }
}

export interface ProposalResolutionResult {
  ok: boolean;
  status: ProposalStatus | "not_found" | "already_resolved";
  proposal?: JarvisProposalRecord;
  executionResult?: unknown;
  updatedTotals?: LoanTotalsSnapshot | null;
  message: string;
}

/**
 * Atomically approves a pending proposal and executes its repository mutation exactly once.
 * Subsequent calls, expired proposals, or rejected proposals never execute writes.
 */
export async function approveProposal(
  proposalId: string,
  options?: {
    now?: Date;
    prisma?: ProposalPrismaClient;
  },
): Promise<ProposalResolutionResult> {
  const now = options?.now ?? new Date();
  const prisma =
    options?.prisma ?? (getPrisma() as unknown as ProposalPrismaClient);

  const runApprove = async (
    tx: ProposalPrismaClient,
  ): Promise<ProposalResolutionResult> => {
    const existing = await tx.jarvisProposal.findUnique({
      where: { id: proposalId },
    });

    if (!existing) {
      return {
        ok: false,
        status: "not_found",
        message: "Proposal not found.",
      };
    }

    if (existing.status !== "pending") {
      return {
        ok: false,
        status: "already_resolved",
        proposal: existing,
        message: `Proposal was already ${existing.status}.`,
      };
    }

    if (existing.expiresAt.getTime() <= now.getTime()) {
      await tx.jarvisProposal.updateMany({
        where: { id: proposalId, status: "pending" },
        data: { status: "expired", resolvedAt: now, updatedAt: now },
      });
      return {
        ok: false,
        status: "expired",
        proposal: { ...existing, status: "expired", resolvedAt: now },
        message: "Proposal expired after 24 hours; nothing written.",
      };
    }

    const claimed = await tx.jarvisProposal.updateMany({
      where: {
        id: proposalId,
        status: "pending",
        expiresAt: { gt: now },
      },
      data: {
        status: "approved",
        resolvedAt: now,
        updatedAt: now,
      },
    });

    if (claimed.count !== 1) {
      return {
        ok: false,
        status: "already_resolved",
        proposal: existing,
        message: "Proposal was already resolved.",
      };
    }

    const executionResult = await executeProposalPayload(existing, tx);
    const affectedDomains = mapProposalToDomains(
      existing.kind,
      (existing.payload ?? null) as Record<string, unknown> | null,
    );
    const updatedTotals = affectedDomains.includes("finance")
      ? await computeLoanTotalsInTx(tx)
      : null;

    const updated = (await tx.jarvisProposal.findUnique({
      where: { id: proposalId },
    })) ?? {
      ...existing,
      status: "approved",
      resolvedAt: now,
    };

    return {
      ok: true,
      status: "approved",
      proposal: updated,
      executionResult,
      updatedTotals,
      message: `Approved: ${existing.summary}`,
    };
  };

  const result =
    typeof prisma.$transaction === "function"
      ? await prisma.$transaction((tx) => runApprove(tx))
      : await runApprove(prisma);

  if (!options?.prisma && result.ok) {
    await import("./hot-cache")
      .then((m) => m.invalidateProfileHotCache())
      .catch(() => {});
  }

  return result;
}

/**
 * Marks a pending proposal as rejected without running any repository mutation.
 */
export async function rejectProposal(
  proposalId: string,
  options?: {
    now?: Date;
    prisma?: ProposalPrismaClient;
  },
): Promise<ProposalResolutionResult> {
  const now = options?.now ?? new Date();
  const prisma =
    options?.prisma ?? (getPrisma() as unknown as ProposalPrismaClient);

  const existing = await prisma.jarvisProposal.findUnique({
    where: { id: proposalId },
  });

  if (!existing) {
    return {
      ok: false,
      status: "not_found",
      message: "Proposal not found.",
    };
  }

  if (existing.status !== "pending") {
    return {
      ok: false,
      status: "already_resolved",
      proposal: existing,
      message: `Proposal was already ${existing.status}.`,
    };
  }

  if (existing.expiresAt.getTime() <= now.getTime()) {
    await prisma.jarvisProposal.updateMany({
      where: { id: proposalId, status: "pending" },
      data: { status: "expired", resolvedAt: now, updatedAt: now },
    });
    return {
      ok: false,
      status: "expired",
      proposal: { ...existing, status: "expired", resolvedAt: now },
      message: "Proposal already expired.",
    };
  }

  const claimed = await prisma.jarvisProposal.updateMany({
    where: {
      id: proposalId,
      status: "pending",
      expiresAt: { gt: now },
    },
    data: {
      status: "rejected",
      resolvedAt: now,
      updatedAt: now,
    },
  });

  if (claimed.count !== 1) {
    return {
      ok: false,
      status: "already_resolved",
      proposal: existing,
      message: "Proposal was already resolved.",
    };
  }

  const updated = (await prisma.jarvisProposal.findUnique({
    where: { id: proposalId },
  })) ?? {
    ...existing,
    status: "rejected",
    resolvedAt: now,
  };

  return {
    ok: true,
    status: "rejected",
    proposal: updated,
    message: `Skipped: ${existing.summary}`,
  };
}
