/**
 * @file quick-action-service.ts
 * @description Executes interactive Task, Habit, and Proposal Quick Actions triggered from
 *              Web CommandChat ActionChip pills (`POST /api/jarvis/actions/quick`).
 *              Enforces Zod validation, Redis 60s idempotency, Postgres persistence, and
 *              Singapore hot-cache invalidation with zero exposed internal DB IDs.
 *
 * @responsibilities
 * - Validate Task/Habit/Proposal quick-action payloads via Zod discriminated union.
 * - Guard duplicate taps cleanly via `jarvis:idempotency:<sha256>` (60s TTL) while allowing
 *   Done <-> Undo / Mark <-> Unmark toggles.
 * - Mutate Postgres state cleanly and invalidate `jarvis:hot:profile:v1`.
 * - Return next toggle ActionChip and mutatedDomains for live TodaySnapshot sync.
 *
 * @dependencies
 * - zod, node:crypto
 * - src/server/db/prisma: getPrisma
 * - src/server/jarvis/circuit-breaker: getUpstashRedisClient
 * - src/server/jarvis/hot-cache: invalidateProfileHotCache, HotCacheRedisClient
 * - src/server/jarvis/task-repository: completeTask, TaskPrismaClient
 * - src/server/jarvis/habit-repository: logHabitEntry, resolveDefinedHabitName, HabitPrismaClient
 * - src/server/jarvis/life-os/life-os-service: updateWorkspaceTask, LifeOsServicePrismaClient
 * - src/server/jarvis/proposal-repository: approveProposal, rejectProposal, mapProposalToDomains
 * - src/server/jarvis/formatters/outbound-formatter: buildTaskActionChips, buildHabitActionChips, stripInternalIds
 *
 * @usedBy
 * - src/app/api/jarvis/actions/quick/route.ts
 * - tests/jarvis-v8-m2.test.ts
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import crypto from "node:crypto";
import { z } from "zod";
import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "../circuit-breaker";
import {
  buildHabitActionChips,
  buildTaskActionChips,
  getTodayIstDateKey,
  sanitizeActionChipLabel,
  stripInternalIds,
  type ActionChip,
} from "../formatters/outbound-formatter";
import {
  logHabitEntry,
  resolveDefinedHabitName,
  type HabitPrismaClient,
} from "../habit-repository";
import {
  invalidateProfileHotCache,
  type HotCacheRedisClient,
} from "../hot-cache";
import {
  approveProposal,
  mapProposalToDomains,
  rejectProposal,
  type MutatedDomain,
  type ProposalPrismaClient,
} from "../proposal-repository";
import { completeTask, type TaskPrismaClient } from "../task-repository";
import {
  updateWorkspaceTask,
  type LifeOsServicePrismaClient,
} from "./life-os-service";

export const quickActionRequestSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum(["task_complete", "task_not_done"]),
    taskId: z.string().trim().min(1).max(128),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({
    kind: z.enum(["habit_mark", "habit_unmark"]),
    habitName: z.string().trim().min(1).max(128),
    date: z
      .string()
      .trim()
      .regex(/^\d{4}-\d{2}-\d{2}$/, "date must be YYYY-MM-DD")
      .optional(),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
  z.object({
    kind: z.enum(["proposal_approve", "proposal_reject"]),
    proposalId: z.string().trim().min(1).max(128),
    idempotencyKey: z.string().trim().min(1).max(128).optional(),
  }),
]);

export type QuickActionRequest = z.infer<typeof quickActionRequestSchema>;

export interface QuickActionResult {
  ok: boolean;
  deduped?: boolean;
  statusLabel: string;
  mutatedDomains: MutatedDomain[];
  nextChip?: ActionChip;
  error?: string;
}

export interface QuickActionDeps {
  prisma?: Partial<TaskPrismaClient> &
    Partial<HabitPrismaClient> &
    Partial<ProposalPrismaClient> &
    Partial<LifeOsServicePrismaClient>;
  redis?:
    | (HotCacheRedisClient & { del?: (...keys: string[]) => Promise<unknown> })
    | null;
  completeTaskFn?: typeof completeTask;
  reopenTaskFn?: (
    taskId: string,
    prisma?: QuickActionDeps["prisma"],
  ) => Promise<{ id: string; title: string } | null>;
  logHabitFn?: typeof logHabitEntry;
  approveProposalFn?: typeof approveProposal;
  rejectProposalFn?: typeof rejectProposal;
  invalidateCacheFn?: (redis?: HotCacheRedisClient | null) => Promise<void>;
}

const LOCAL_QUICK_IDEMPOTENCY = new Map<string, number>();

function hashIdempotencyToken(raw: string): string {
  return `jarvis:idempotency:${crypto.createHash("sha256").update(raw).digest("hex")}`;
}

/**
 * Clears local 60s idempotency tokens when a habit is mutated outside quick actions
 * (e.g. from `/admin/habits` or chat tool calls) so UI toggles never read stale state.
 */
export function invalidateQuickHabitIdempotency(
  habitName: string,
  dateKey: string = getTodayIstDateKey(),
): void {
  const normalizedName = habitName.trim().toLowerCase();
  LOCAL_QUICK_IDEMPOTENCY.delete(
    hashIdempotencyToken(`quick:habit_mark:${normalizedName}:${dateKey}`),
  );
  LOCAL_QUICK_IDEMPOTENCY.delete(
    hashIdempotencyToken(`quick:habit_unmark:${normalizedName}:${dateKey}`),
  );
}

function getOppositeStateToken(input: QuickActionRequest): string | null {
  switch (input.kind) {
    case "task_complete":
      return `quick:task_not_done:${input.taskId}`;
    case "task_not_done":
      return `quick:task_complete:${input.taskId}`;
    case "habit_mark":
      return `quick:habit_unmark:${input.habitName.trim().toLowerCase()}:${input.date ?? getTodayIstDateKey()}`;
    case "habit_unmark":
      return `quick:habit_mark:${input.habitName.trim().toLowerCase()}:${input.date ?? getTodayIstDateKey()}`;
    default:
      return null;
  }
}

function buildStateToken(input: QuickActionRequest): string {
  switch (input.kind) {
    case "task_complete":
    case "task_not_done":
      return `quick:${input.kind}:${input.taskId}`;
    case "habit_mark":
    case "habit_unmark":
      return `quick:${input.kind}:${input.habitName.trim().toLowerCase()}:${input.date ?? getTodayIstDateKey()}`;
    case "proposal_approve":
    case "proposal_reject":
      return `quick:${input.kind}:${input.proposalId}`;
  }
}

async function claimQuickActionIdempotency(
  input: QuickActionRequest,
  redisOverride?: QuickActionDeps["redis"],
): Promise<boolean> {
  const token = input.idempotencyKey
    ? `quick:key:${input.idempotencyKey}`
    : buildStateToken(input);
  const key = hashIdempotencyToken(token);
  const oppositeToken = input.idempotencyKey
    ? null
    : getOppositeStateToken(input);
  const oppositeKey = oppositeToken
    ? hashIdempotencyToken(oppositeToken)
    : null;

  const redis =
    redisOverride !== undefined
      ? redisOverride
      : await getUpstashRedisClient().catch(() => null);

  if (redis) {
    try {
      const [existing] = await redis.mget<[string | null]>(key);
      if (existing) return false;
      await redis.set(key, "1", { ex: 60 });
      if (
        oppositeKey &&
        typeof (redis as { del?: (...k: string[]) => Promise<unknown> }).del ===
          "function"
      ) {
        await (redis as { del: (...k: string[]) => Promise<unknown> })
          .del(oppositeKey)
          .catch(() => {});
      }
      return true;
    } catch {
      return true;
    }
  }

  const now = Date.now();
  for (const [k, exp] of LOCAL_QUICK_IDEMPOTENCY.entries()) {
    if (exp <= now) LOCAL_QUICK_IDEMPOTENCY.delete(k);
  }
  if (LOCAL_QUICK_IDEMPOTENCY.has(key)) {
    return false;
  }
  LOCAL_QUICK_IDEMPOTENCY.set(key, now + 60_000);
  if (oppositeKey) {
    LOCAL_QUICK_IDEMPOTENCY.delete(oppositeKey);
  }
  return true;
}

async function defaultReopenTask(
  taskId: string,
  prisma?: QuickActionDeps["prisma"],
): Promise<{ id: string; title: string } | null> {
  const client = (prisma ??
    getPrisma()) as unknown as Partial<LifeOsServicePrismaClient> &
    Partial<TaskPrismaClient>;
  if (typeof client.jarvisTask?.findUnique === "function") {
    try {
      const updated = await updateWorkspaceTask(
        taskId,
        { status: "todo" },
        prisma as never,
      );
      return { id: updated.id, title: updated.title };
    } catch {
      // Fallback below for partial mocks
    }
  }
  if (typeof client.jarvisTask?.update === "function") {
    const updated = await client.jarvisTask.update({
      where: { id: taskId },
      data: { status: "todo", completedAt: null },
    });
    return { id: updated.id, title: updated.title };
  }
  return null;
}

/**
 * Executes an interactive ActionChip mutation with 60s Redis idempotency and hot-cache invalidation.
 */
export async function executeQuickAction(
  rawInput: unknown,
  deps?: QuickActionDeps,
): Promise<QuickActionResult> {
  const parsed = quickActionRequestSchema.safeParse(rawInput);
  if (!parsed.success) {
    return {
      ok: false,
      statusLabel: "Invalid quick action payload.",
      mutatedDomains: [],
      error: parsed.error.issues[0]?.message ?? "Invalid quick action payload.",
    };
  }

  const input = parsed.data;
  const claimed = await claimQuickActionIdempotency(input, deps?.redis);
  if (!claimed) {
    return {
      ok: true,
      deduped: true,
      statusLabel: "Already processed.",
      mutatedDomains: [],
    };
  }

  const invalidateFn = deps?.invalidateCacheFn ?? invalidateProfileHotCache;

  if (input.kind === "task_complete" || input.kind === "task_not_done") {
    const isComplete = input.kind === "task_complete";
    const updated = isComplete
      ? await (deps?.completeTaskFn ?? completeTask)(
          input.taskId,
          deps?.prisma as TaskPrismaClient | undefined,
        )
      : await (deps?.reopenTaskFn ?? defaultReopenTask)(
          input.taskId,
          deps?.prisma,
        );

    if (!updated) {
      return {
        ok: false,
        statusLabel: "Task not found.",
        mutatedDomains: [],
        error: "Task not found.",
      };
    }

    await invalidateFn(deps?.redis).catch(() => {});
    const cleanTitle = sanitizeActionChipLabel(updated.title, 36);
    return {
      ok: true,
      statusLabel: stripInternalIds(
        isComplete ? `Completed: ${cleanTitle}` : `Reopened: ${cleanTitle}`,
      ),
      mutatedDomains: ["tasks", "goals"],
      nextChip: buildTaskActionChips(
        { id: updated.id, title: updated.title },
        isComplete ? "completed" : "open",
      )[0],
    };
  }

  if (input.kind === "habit_mark" || input.kind === "habit_unmark") {
    const isMark = input.kind === "habit_mark";
    const resolvedName = await resolveDefinedHabitName(
      input.habitName,
      deps?.prisma as HabitPrismaClient | undefined,
    ).catch(() => input.habitName);
    const dateKey = input.date ?? getTodayIstDateKey();

    const logged = await (deps?.logHabitFn ?? logHabitEntry)(
      {
        habitName: resolvedName,
        completed: isMark,
        date: new Date(`${dateKey}T12:00:00+05:30`),
      },
      deps?.prisma as HabitPrismaClient | undefined,
    );

    await invalidateFn(deps?.redis).catch(() => {});
    const cleanName = sanitizeActionChipLabel(logged.habitName, 36);
    return {
      ok: true,
      statusLabel: stripInternalIds(
        isMark ? `Logged habit: ${cleanName}` : `Unmarked habit: ${cleanName}`,
      ),
      mutatedDomains: ["habits"],
      nextChip: buildHabitActionChips(
        {
          name: logged.habitName,
          date: dateKey,
          completedToday: isMark,
        },
        isMark ? "logged" : "open",
      )[0],
    };
  }

  // proposal_approve / proposal_reject
  const proposalAction = input as {
    kind: "proposal_approve" | "proposal_reject";
    proposalId: string;
  };
  const isApprove = proposalAction.kind === "proposal_approve";
  const proposalRes = isApprove
    ? await (deps?.approveProposalFn ?? approveProposal)(
        proposalAction.proposalId,
        {
          prisma: deps?.prisma as ProposalPrismaClient | undefined,
        },
      )
    : await (deps?.rejectProposalFn ?? rejectProposal)(
        proposalAction.proposalId,
        {
          prisma: deps?.prisma as ProposalPrismaClient | undefined,
        },
      );

  if (!proposalRes.ok) {
    return {
      ok: false,
      statusLabel: stripInternalIds(proposalRes.message),
      mutatedDomains: [],
      error: stripInternalIds(proposalRes.message),
    };
  }

  await invalidateFn(deps?.redis).catch(() => {});
  const domains: MutatedDomain[] =
    isApprove && proposalRes.proposal
      ? mapProposalToDomains(
          proposalRes.proposal.kind,
          (proposalRes.proposal.payload ?? null) as Record<
            string,
            unknown
          > | null,
        )
      : [];

  return {
    ok: true,
    statusLabel: stripInternalIds(proposalRes.message),
    mutatedDomains: domains,
  };
}
