/**
 * @file jarvis-phase2.actions.ts
 * @description Next.js Server Actions for JARVIS command center, habit tracking,
 *              task completion, loan tracking, job application pipeline, and proposal approvals.
 *
 * @responsibilities
 * - Guard all operations with requireAdminSession().
 * - Provide data loaders for /admin/jarvis and /admin/jarvis/finance.
 * - Handle proposal approve/skip actions atomically via proposal-repository.
 * - Handle habit checkboxes, task status toggling, and fast creation from UI.
 * - Handle expense, loan payment, and job application creation.
 * - Zero portfolio cache invalidations (JARVIS state is admin-only).
 *
 * @dependencies
 * - src/server/auth/session.ts: Admin JWT guard
 * - src/server/jarvis/chat-service.ts: Recent messages & onboarding
 * - src/server/jarvis/finance-repository.ts: Finance CRUD & metrics
 * - src/server/jarvis/habit-repository.ts: Habit logging & streaks
 * - src/server/jarvis/job-repository.ts: Job application tracking
 * - src/server/jarvis/task-repository.ts: Task mutations
 * - src/server/jarvis/profile-repository.ts: LifeGoals & ScheduleWindows
 * - src/server/jarvis/proposal-repository.ts: Proposal queue & resolution
 *
 * @usedBy
 * - src/components/admin/jarvis/*
 * - src/app/admin/(dashboard)/jarvis/*
 *
 * @author Divyesh
 * @created 2026-11-24
 */

"use server";

import { requireAdminSession } from "@/server/auth/session";
import {
  ensureInitialOnboardingQuestion,
  getRecentChatMessages,
} from "@/server/jarvis/chat-service";
import {
  getFinanceSummary,
  logExpenseEntry,
  logLoanPaymentEntry,
} from "@/server/jarvis/finance-repository";
import {
  getTodayHabitsOverview,
  logHabitEntry,
} from "@/server/jarvis/habit-repository";
import {
  getJobFunnelMetrics,
  logJobApplicationEntry,
  updateJobApplicationStatus,
} from "@/server/jarvis/job-repository";
import {
  listLifeGoals,
  listScheduleWindows,
} from "@/server/jarvis/profile-repository";
import {
  approveProposal,
  listPendingProposals,
  mapProposalToDomains,
  rejectProposal,
  type MutatedDomain,
} from "@/server/jarvis/proposal-repository";
import {
  completeTask,
  createTask,
  getTodayTasksSummary,
  parseTaskDueDate,
} from "@/server/jarvis/task-repository";
import {
  dismissWebReminderNotice,
  listWebReminderNotices,
  syncDueRemindersToWebInbox,
} from "@/server/jarvis/web-reminder-inbox";
import {
  logExpenseArgsSchema,
  logLoanPaymentArgsSchema,
} from "@/server/jarvis/tool-definitions";
import type {
  JobApplicationStatus,
  ProjectTag,
} from "@/server/jarvis/categories";

/**
 * Loads data for /admin/jarvis Command Center.
 * Seeds the first onboarding question when the profile and transcript are empty.
 */
export async function getJarvisCommandCenterDataAction() {
  await requireAdminSession();

  try {
    await ensureInitialOnboardingQuestion();

    const { listGoalsTree, listWorkspaceTasks } =
      await import("@/server/jarvis/life-os/life-os-service");

    const { listTodayAgendaEvents } =
      await import("@/server/jarvis/google/calendar-service");
    const { getPrisma } = await import("@/server/db/prisma");

    const [
      tasksSummary,
      habits,
      finance,
      messages,
      proposals,
      scheduleWindows,
      goals,
      webReminders,
      lifeOsTree,
      workspaceTasks,
      calendarAgenda,
    ] = await Promise.all([
      getTodayTasksSummary(),
      getTodayHabitsOverview(),
      getFinanceSummary(),
      getRecentChatMessages(10),
      listPendingProposals(),
      listScheduleWindows(),
      listLifeGoals(),
      listWebReminderNotices().catch(() => []),
      listGoalsTree().catch(() => ({
        flatGoals: [] as Array<{
          title: string;
          progressPct: number;
          status: string;
        }>,
      })),
      listWorkspaceTasks({}).catch(() => []),
      listTodayAgendaEvents({ prisma: getPrisma() as never }).catch(() => ({
        connected: false,
        items: [] as Array<{
          calendarLabel: "Primary" | "JARVIS OS";
          calendarId: string;
          summary: string;
          startIso: string;
          startIst: string;
          endIst: string;
          location?: string | null;
        }>,
      })),
    ]);

    const lifeOsActiveGoals = (lifeOsTree.flatGoals ?? [])
      .filter(
        (g) =>
          g.status === "active" ||
          g.status === "on_track" ||
          g.status === "at_risk",
      )
      .sort((a, b) => b.progressPct - a.progressPct)
      .slice(0, 6)
      .map((g) => ({ title: g.title, progressPct: g.progressPct }));

    const workspaceOpenTasks = workspaceTasks
      .filter(
        (t) =>
          t.status === "todo" ||
          t.status === "in_progress" ||
          t.status === "backlog",
      )
      .slice(0, 12)
      .map((t) => ({
        id: t.id,
        title: t.title,
        projectTitle: t.project?.title ?? null,
      }));

    return {
      success: true,
      data: {
        tasksSummary,
        habits,
        finance,
        messages,
        proposals,
        scheduleWindows,
        goals,
        webReminders,
        lifeOsActiveGoals,
        workspaceOpenTasks,
        googleCalendarConnected: calendarAgenda.connected,
        todayCalendarEvents: calendarAgenda.items,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load command center data.",
    };
  }
}

/**
 * Loads current pending proposals and full command center summary after chat or approval.
 */
export async function getPendingProposalsAction() {
  await requireAdminSession();
  try {
    const proposals = await listPendingProposals();
    return { success: true, proposals };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to load proposals.",
    };
  }
}

/**
 * Approves a pending proposal and refreshes all affected Center panels.
 */
export async function approveProposalAction(proposalId: string) {
  await requireAdminSession();

  try {
    const resolution = await approveProposal(proposalId);
    const mutatedDomains: MutatedDomain[] =
      resolution.ok && resolution.proposal
        ? mapProposalToDomains(
            resolution.proposal.kind,
            (resolution.proposal.payload ?? null) as Record<
              string,
              unknown
            > | null,
          )
        : [];
    const [proposals, tasksSummary, habits, finance, scheduleWindows, goals] =
      await Promise.all([
        listPendingProposals(),
        getTodayTasksSummary(),
        getTodayHabitsOverview(),
        getFinanceSummary(),
        listScheduleWindows(),
        listLifeGoals(),
      ]);

    return {
      success: resolution.ok,
      message: resolution.message,
      mutatedDomains,
      proposals,
      tasksSummary,
      habits,
      finance,
      scheduleWindows,
      goals,
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to approve proposal.",
    };
  }
}

/**
 * Skips (rejects) a pending proposal without executing any repository write.
 */
export async function rejectProposalAction(proposalId: string) {
  await requireAdminSession();

  try {
    const resolution = await rejectProposal(proposalId);
    const proposals = await listPendingProposals();

    return {
      success: resolution.ok,
      message: resolution.message,
      proposals,
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to skip proposal.",
    };
  }
}

/**
 * Loads today's habits overview.
 */
export async function getTodayHabitsAction() {
  await requireAdminSession();
  try {
    const habits = await getTodayHabitsOverview();
    return { success: true, habits };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to load habits.",
    };
  }
}

/**
 * Loads stored schedule windows and life goals.
 */
export async function getProfileSnapshotAction() {
  await requireAdminSession();
  try {
    const [scheduleWindows, goals] = await Promise.all([
      listScheduleWindows(),
      listLifeGoals(),
    ]);
    return { success: true, scheduleWindows, goals };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to load profile data.",
    };
  }
}

/**
 * Loads today's tasks summary.
 */
export async function getTodayTasksSummaryAction() {
  await requireAdminSession();
  try {
    const tasksSummary = await getTodayTasksSummary();
    return { success: true, tasksSummary };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to load tasks.",
    };
  }
}

/**
 * Toggles or logs completion for a user-defined habit.
 */
export async function toggleHabitAction(
  habitName: string,
  completed: boolean,
  notes?: string,
) {
  await requireAdminSession();

  try {
    await logHabitEntry({ habitName, completed, notes });
    const habits = await getTodayHabitsOverview();
    return { success: true, habits };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to toggle habit.",
    };
  }
}

/**
 * Toggles task status between pending and completed.
 */
export async function toggleTaskCompleteAction(
  taskId: string,
  isCompleted: boolean,
) {
  await requireAdminSession();

  try {
    if (isCompleted) {
      await completeTask(taskId);
    } else {
      const { getPrisma } = await import("@/server/db/prisma");
      const { invalidateProfileHotCache } =
        await import("@/server/jarvis/hot-cache");
      await getPrisma().jarvisTask.update({
        where: { id: taskId },
        data: { status: "pending" },
      });
      await invalidateProfileHotCache();
    }

    const tasksSummary = await getTodayTasksSummary();
    return { success: true, tasksSummary };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to update task.",
    };
  }
}

/**
 * Creates a new task directly from the command center UI.
 */
/**
 * Marks a Life OS workspace task completed from Center snapshot.
 */
export async function toggleWorkspaceTaskCompleteAction(
  taskId: string,
  isCompleted: boolean,
) {
  await requireAdminSession();

  try {
    const { updateWorkspaceTask } =
      await import("@/server/jarvis/life-os/life-os-service");
    await updateWorkspaceTask(taskId, {
      status: isCompleted ? "completed" : "todo",
    });
    return { success: true as const };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to update workspace task.",
    };
  }
}

/**
 * Creates a Life OS goal from quick capture (kind: custom).
 */
export async function createLifeOsGoalFromUiAction(input: {
  title: string;
  horizon?: "short" | "mid" | "long";
}) {
  await requireAdminSession();

  try {
    const { createLifeOsGoal } =
      await import("@/server/jarvis/life-os/life-os-service");
    const goal = await createLifeOsGoal({
      title: input.title.trim(),
      horizon: input.horizon ?? "short",
    });
    return { success: true as const, goal: { title: goal.title } };
  } catch (error) {
    return {
      success: false as const,
      error: error instanceof Error ? error.message : "Failed to create goal.",
    };
  }
}

export async function createTaskFromUiAction(
  title: string,
  priority?: "low" | "medium" | "high" | "urgent",
  projectTag?: ProjectTag,
  description?: string,
  dueDate?: string,
) {
  await requireAdminSession();

  try {
    await createTask({
      title,
      priority,
      projectTag,
      description,
      dueDate: parseTaskDueDate(dueDate),
    });
    const tasksSummary = await getTodayTasksSummary();
    return { success: true, tasksSummary };
  } catch (error) {
    return {
      success: false,
      error: error instanceof Error ? error.message : "Failed to create task.",
    };
  }
}

/**
 * Lists active due web reminder notices for Center polling.
 */
export async function getWebReminderNoticesAction() {
  await requireAdminSession();

  try {
    const notices = await syncDueRemindersToWebInbox();
    return { success: true, notices };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load web reminder notices.",
    };
  }
}

/**
 * Dismisses a web reminder notice from the Center inbox.
 */
export async function dismissWebReminderNoticeAction(reminderId: string) {
  await requireAdminSession();

  try {
    const notices = await dismissWebReminderNotice(reminderId);
    return { success: true, notices };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to dismiss reminder notice.",
    };
  }
}

/**
 * Loads data for /admin/jarvis/finance dashboard.
 */
export async function getFinanceAndPipelineDataAction() {
  await requireAdminSession();

  try {
    const [finance, funnelData] = await Promise.all([
      getFinanceSummary(),
      getJobFunnelMetrics(),
    ]);

    return {
      success: true,
      data: {
        finance,
        funnelData,
      },
    };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load finance and career data.",
    };
  }
}

/**
 * Records a loan payment from the finance UI.
 */
export async function logLoanPaymentFromUiAction(
  amountRupees: number,
  notes?: string,
) {
  await requireAdminSession();

  try {
    const parsed = logLoanPaymentArgsSchema.parse({ amountRupees, notes });

    await logLoanPaymentEntry({
      amountRupees: parsed.amountRupees,
      notes: parsed.notes,
    });
    const finance = await getFinanceSummary();
    return { success: true, finance };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to record loan payment.",
    };
  }
}

/**
 * Records an expense from the finance UI.
 */
export async function logExpenseFromUiAction(
  amountRupees: number,
  category: string,
  description: string,
) {
  await requireAdminSession();

  try {
    const parsed = logExpenseArgsSchema.parse({
      amountRupees,
      category,
      description,
    });

    await logExpenseEntry({
      amountRupees: parsed.amountRupees,
      category: parsed.category,
      description: parsed.description,
    });
    const finance = await getFinanceSummary();
    return { success: true, finance };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error ? error.message : "Failed to record expense.",
    };
  }
}

/**
 * Records a job application in the career pipeline.
 */
export async function logJobApplicationFromUiAction(
  company: string,
  role: string,
  status?: JobApplicationStatus,
  notes?: string,
  sourceUrl?: string,
) {
  await requireAdminSession();

  try {
    await logJobApplicationEntry({
      company,
      role,
      status,
      notes,
      sourceUrl,
    });
    const funnelData = await getJobFunnelMetrics();
    return { success: true, funnelData };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to log job application.",
    };
  }
}

/**
 * Loads today's Google Calendar agenda (primary + JARVIS OS when synced).
 */
export async function getTodayCalendarAgendaAction() {
  await requireAdminSession();
  try {
    const { getPrisma } = await import("@/server/db/prisma");
    const { listTodayAgendaEvents } =
      await import("@/server/jarvis/google/calendar-service");
    const agenda = await listTodayAgendaEvents({
      prisma: getPrisma() as never,
    });
    return { success: true as const, ...agenda };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to load calendar agenda.",
      connected: false,
      items: [],
    };
  }
}

/**
 * Creates a quick calendar event on primary or JARVIS OS calendar.
 */
export async function createQuickCalendarEventAction(input: {
  summary: string;
  startIso: string;
  endIso?: string;
  calendarTarget?: "primary" | "jarvis_os";
}) {
  await requireAdminSession();
  const summary = input.summary?.trim();
  const startIso = input.startIso?.trim();
  if (!summary || !startIso) {
    return {
      success: false as const,
      error: "Title and start time are required.",
    };
  }

  try {
    const { getPrisma } = await import("@/server/db/prisma");
    const { createCalendarEvent } =
      await import("@/server/jarvis/google/calendar-service");
    const { getJarvisSettings } =
      await import("@/server/jarvis/voice-settings-repository");
    const prisma = getPrisma();
    let calendarId = "primary";
    if (input.calendarTarget === "jarvis_os") {
      const settings = await getJarvisSettings(prisma as never);
      const syncId = settings?.googleCalendarSyncId?.trim();
      if (!syncId) {
        return {
          success: false as const,
          error: "JARVIS OS calendar is not synced yet.",
        };
      }
      calendarId = syncId;
    }

    const created = await createCalendarEvent(
      {
        summary,
        startIso,
        endIso: input.endIso?.trim() || undefined,
        calendarId,
      },
      { prisma: prisma as never },
    );

    return {
      success: true as const,
      event: {
        summary: created.event.summary,
        startIst: created.event.startIst,
        endIst: created.event.endIst,
        calendarId,
      },
    };
  } catch (error) {
    return {
      success: false as const,
      error:
        error instanceof Error
          ? error.message
          : "Failed to create calendar event.",
    };
  }
}

/**
 * Updates an existing job application status.
 */
export async function updateJobApplicationStatusAction(
  id: string,
  status: JobApplicationStatus,
) {
  await requireAdminSession();

  try {
    await updateJobApplicationStatus(id, status);
    const funnelData = await getJobFunnelMetrics();
    return { success: true, funnelData };
  } catch (error) {
    return {
      success: false,
      error:
        error instanceof Error
          ? error.message
          : "Failed to update job application status.",
    };
  }
}
