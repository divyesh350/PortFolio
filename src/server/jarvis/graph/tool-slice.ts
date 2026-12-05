/**
 * @file tool-slice.ts
 * @description Slices existing JARVIS tool definitions (`tool-definitions.ts`) and Zod schemas
 *              per specialist agent, binding execution cleanly through `dispatchTool`.
 *
 * @responsibilities
 * - Expose LangChain `DynamicStructuredTool` instances scoped to each specialist's allowed tool names.
 * - Preserve dynamic `HabitDefinition` enum constraints on `logHabit` / `getHabitStreak`.
 * - Reuse `dispatchTool` from `tool-orchestrator.ts` so proposal gating, `mutatedDomains`,
 *   and `verifiedApprovalExecuted` stay 100% consistent.
 *
 * @dependencies
 * - @langchain/core/tools: tool, StructuredToolInterface
 * - zod: z
 * - src/server/jarvis/persona-repository.ts: getActivePersona, generateMetaPromptProposal
 * - src/server/jarvis/tool-definitions.ts: Zod schemas and getJarvisTools
 * - src/server/jarvis/tool-orchestrator.ts: dispatchTool, ExecutedToolRecord, ToolExecutionContext
 * - src/server/jarvis/graph/state.ts: GraphStreamHooks
 *
 * @usedBy
 * - src/server/jarvis/graph/agents/*
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { type StructuredToolInterface, tool } from "@langchain/core/tools";
import { z } from "zod";
import {
  generateMetaPromptProposal,
  getActivePersona,
} from "../persona-repository";
import {
  addHabitDefinitionArgsSchema,
  askUserArgsSchema,
  cancelReminderArgsSchema,
  completeTaskArgsSchema,
  createCalendarEventArgsSchema,
  createGmailDraftArgsSchema,
  createReminderArgsSchema,
  createTaskArgsSchema,
  decomposeGoalArgsSchema,
  executeProposalArgsSchema,
  extractEmailActionItemsArgsSchema,
  getHabitStreakArgsSchema,
  getJarvisTools,
  getLifeOsSnapshotArgsSchema,
  listCalendarEventsArgsSchema,
  listJobApplicationsArgsSchema,
  listRemindersArgsSchema,
  listTasksArgsSchema,
  logExpenseArgsSchema,
  logJobApplicationArgsSchema,
  logLoanPaymentArgsSchema,
  manageLifeAreaArgsSchema,
  manageWorkspaceProjectArgsSchema,
  proposeDeleteCalendarEventArgsSchema,
  proposeGoalUpdateArgsSchema,
  readEmailThreadArgsSchema,
  readSelfDossierArgsSchema,
  resetLoanPaymentsArgsSchema,
  saveLifeGoalArgsSchema,
  placesSearchArgsSchema,
  proposeBrowserApplicationArgsSchema,
  scrapeUrlArgsSchema,
  searchEmailsArgsSchema,
  setScheduleWindowArgsSchema,
  syncScheduleWindowsToGoogleCalendarArgsSchema,
  updateCalendarEventArgsSchema,
  updateHabitDefinitionArgsSchema,
  updateLifeGoalArgsSchema,
  updateTaskArgsSchema,
  updateWorkspaceProjectArgsSchema,
  voidFinanceEntryArgsSchema,
  webSearchArgsSchema,
} from "../tool-definitions";
import {
  dispatchTool,
  type ExecutedToolRecord,
  type ToolExecutionContext,
} from "../tool-orchestrator";
import type { GraphStreamHooks } from "./state";

export const OPS_CORE_TOOLS = [
  "getProfile",
  "executeProposal",
  "askUser",
] as const;

export const OPS_DAILY_PLAN_TOOLS = [
  "listTasks",
  "createTask",
  "updateTask",
  "completeTask",
  "logHabit",
  "getHabitStreak",
  "listReminders",
  "createReminder",
  "cancelReminder",
  "listCalendarEvents",
  "createCalendarEvent",
] as const;

export const OPS_GOALS_PROJECTS_TOOLS = [
  "saveLifeGoal",
  "proposeGoalUpdate",
  "updateLifeGoal",
  "decomposeGoal",
  "manageLifeArea",
  "manageWorkspaceProject",
  "updateWorkspaceProject",
  "setScheduleWindow",
  "getLifeOsSnapshot",
  "addHabitDefinition",
  "updateHabitDefinition",
] as const;

export const OPS_CALENDAR_GMAIL_TOOLS = [
  "listCalendarEvents",
  "createCalendarEvent",
  "updateCalendarEvent",
  "proposeDeleteCalendarEvent",
  "syncScheduleWindowsToGoogleCalendar",
  "searchEmails",
  "readEmailThread",
  "createGmailDraft",
  "extractEmailActionItems",
] as const;

export const OPS_CAREER_TOOLS = [
  "logJobApplication",
  "listJobApplications",
  "proposeBrowserApplication",
  "readSelfDossier",
] as const;

/**
 * Dynamically slices OpsAgent's 35 tools down to the 1–2 relevant domain groups (8–14 tools)
 * based on task instruction intent, cutting prompt tool-schema tokens from ~4,500 to <= 2,200.
 */
export function selectOpsToolSlice(
  instruction: string,
  allAllowedTools: readonly string[],
): string[] {
  const clean = instruction.trim();
  if (!clean) return [...allAllowedTools];

  const isDailyPlanOrTask =
    /\b(?:plan\s+(?:for\s+)?(?:a\s+|the\s+|to)?day|daily\s+plan|today'?s?\s+(?:plan|schedule)|tasks?|todos?|habb?its?|streaks?|gym|workout|remind(?:ers?)?|what'?s?\s+(?:next|pending|open|on\s+my\s+plate))\b/i.test(
      clean,
    );
  const isGoalsOrProjects =
    /\b(?:goals?|targets?|income|loan|principal|family\s+support|relocation|projects?|workspace|area|life\s+os|decompose|milestones?|schedule\s+windows?|windows?|time\s*blocks?|add\s+(?:a\s+)?habb?it|new\s+habb?it|cadence|update\s+habb?it|start\s+(?:a\s+|tracking\s+)?habb?it)\b/i.test(
      clean,
    );
  const isCalendarOrGmail =
    /\b(?:calendar|events?|meetings?|appointments?|sync\s+schedule|gmails?|emails?|inbox|threads?|drafts?)\b/i.test(
      clean,
    );
  const isCareerOrJobs =
    /\b(?:jobs?|career|applications?|applied|apply|naukri|instahyre|hirist|linkedin|ats|dossier|resume)\b/i.test(
      clean,
    );

  const matchedGroups: Array<readonly string[]> = [];
  if (isDailyPlanOrTask) matchedGroups.push(OPS_DAILY_PLAN_TOOLS);
  if (isGoalsOrProjects) matchedGroups.push(OPS_GOALS_PROJECTS_TOOLS);
  if (isCalendarOrGmail) matchedGroups.push(OPS_CALENDAR_GMAIL_TOOLS);
  if (isCareerOrJobs) matchedGroups.push(OPS_CAREER_TOOLS);

  // If 0 or 3+ domains matched, keep full slice so broad multi-domain commands never miss a tool.
  if (matchedGroups.length === 0 || matchedGroups.length >= 3) {
    return [...allAllowedTools];
  }

  const allowedSet = new Set(allAllowedTools);
  const picked = new Set<string>(
    OPS_CORE_TOOLS.filter((name) => allowedSet.has(name)),
  );
  for (const group of matchedGroups) {
    for (const name of group) {
      if (allowedSet.has(name)) picked.add(name);
    }
  }
  return Array.from(picked);
}

export const READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "askUser",
  "getProfile",
  "getFinanceSummary",
  "listTasks",
  "getHabitStreak",
  "listJobApplications",
  "listReminders",
  "webSearch",
  "placesSearch",
  "scrapeUrl",
  "readSelfDossier",
  "getLifeOsSnapshot",
  "listCalendarEvents",
  "searchEmails",
  "readEmailThread",
  "extractEmailActionItems",
]);

export const WRITE_TOOLS: ReadonlySet<string> = new Set([
  "saveLifeGoal",
  "addHabitDefinition",
  "setScheduleWindow",
  "proposeGoalUpdate",
  "createTask",
  "completeTask",
  "logHabit",
  "logExpense",
  "logLoanPayment",
  "voidFinanceEntry",
  "resetLoanPayments",
  "executeProposal",
  "logJobApplication",
  "proposeBrowserApplication",
  "createReminder",
  "cancelReminder",
  "manageLifeArea",
  "manageWorkspaceProject",
  "decomposeGoal",
  "updateTask",
  "updateWorkspaceProject",
  "updateLifeGoal",
  "updateHabitDefinition",
  "createCalendarEvent",
  "updateCalendarEvent",
  "proposeDeleteCalendarEvent",
  "syncScheduleWindowsToGoogleCalendar",
  "createGmailDraft",
  "proposePersonaDiff",
]);

/**
 * Returns true if a tool mutates state, queues a proposal, or drafts external actions.
 */
export function isWriteToolName(toolName: string): boolean {
  if (WRITE_TOOLS.has(toolName)) return true;
  if (READ_ONLY_TOOLS.has(toolName)) return false;
  // Fail-closed: treat any unknown newly added tool as write-gated until explicitly classified read-only.
  return true;
}

const EMPTY_OBJECT_SCHEMA = z.object({});

const proposePersonaDiffArgsSchema = z.object({
  instruction: z
    .string()
    .trim()
    .min(5, "Provide an explicit persona revision instruction."),
});

function getToolZodSchema(
  toolName: string,
  definedHabitNames: string[],
): z.ZodType {
  switch (toolName) {
    case "askUser":
      return askUserArgsSchema;
    case "getProfile":
    case "getFinanceSummary":
      return EMPTY_OBJECT_SCHEMA;
    case "saveLifeGoal":
      return saveLifeGoalArgsSchema;
    case "addHabitDefinition":
      return addHabitDefinitionArgsSchema;
    case "setScheduleWindow":
      return setScheduleWindowArgsSchema;
    case "proposeGoalUpdate":
      return proposeGoalUpdateArgsSchema;
    case "createTask":
      return createTaskArgsSchema;
    case "completeTask":
      return completeTaskArgsSchema;
    case "listTasks":
      return listTasksArgsSchema;
    case "logHabit":
      return z.object({
        habitName: z
          .string()
          .trim()
          .min(1)
          .describe(
            definedHabitNames.length > 0
              ? `Configured habit name or keywords (${definedHabitNames.join(", ")})`
              : "Configured habit name or keywords",
          ),
        completed: z.boolean().optional(),
        notes: z.string().optional(),
      });
    case "getHabitStreak":
      return definedHabitNames.length > 0
        ? z.object({
            habitName: z
              .string()
              .trim()
              .min(1)
              .describe(`Configured habit (${definedHabitNames.join(", ")})`),
          })
        : getHabitStreakArgsSchema;
    case "logExpense":
      return logExpenseArgsSchema;
    case "logLoanPayment":
      return logLoanPaymentArgsSchema;
    case "voidFinanceEntry":
      return voidFinanceEntryArgsSchema;
    case "resetLoanPayments":
      return resetLoanPaymentsArgsSchema;
    case "executeProposal":
      return executeProposalArgsSchema;
    case "logJobApplication":
      return logJobApplicationArgsSchema;
    case "listJobApplications":
      return listJobApplicationsArgsSchema;
    case "createReminder":
      return createReminderArgsSchema;
    case "listReminders":
      return listRemindersArgsSchema;
    case "cancelReminder":
      return cancelReminderArgsSchema;
    case "webSearch":
      return webSearchArgsSchema;
    case "placesSearch":
      return placesSearchArgsSchema;
    case "proposeBrowserApplication":
      return proposeBrowserApplicationArgsSchema;
    case "scrapeUrl":
      return scrapeUrlArgsSchema;
    case "readSelfDossier":
      return readSelfDossierArgsSchema;
    case "manageLifeArea":
      return manageLifeAreaArgsSchema;
    case "manageWorkspaceProject":
      return manageWorkspaceProjectArgsSchema;
    case "getLifeOsSnapshot":
      return getLifeOsSnapshotArgsSchema;
    case "decomposeGoal":
      return decomposeGoalArgsSchema;
    case "updateTask":
      return updateTaskArgsSchema;
    case "updateWorkspaceProject":
      return updateWorkspaceProjectArgsSchema;
    case "updateLifeGoal":
      return updateLifeGoalArgsSchema;
    case "updateHabitDefinition":
      return updateHabitDefinitionArgsSchema;
    case "listCalendarEvents":
      return listCalendarEventsArgsSchema;
    case "createCalendarEvent":
      return createCalendarEventArgsSchema;
    case "updateCalendarEvent":
      return updateCalendarEventArgsSchema;
    case "proposeDeleteCalendarEvent":
      return proposeDeleteCalendarEventArgsSchema;
    case "syncScheduleWindowsToGoogleCalendar":
      return syncScheduleWindowsToGoogleCalendarArgsSchema;
    case "searchEmails":
      return searchEmailsArgsSchema;
    case "readEmailThread":
      return readEmailThreadArgsSchema;
    case "createGmailDraft":
      return createGmailDraftArgsSchema;
    case "extractEmailActionItems":
      return extractEmailActionItemsArgsSchema;
    case "proposePersonaDiff":
      return proposePersonaDiffArgsSchema;
    default:
      return EMPTY_OBJECT_SCHEMA;
  }
}

/**
 * Builds scoped LangChain tools for an agent slice and returns a map of executors
 * bound to the shared `ToolExecutionContext` + SSE hooks.
 */
export function buildScopedAgentTools(
  allowedToolNames: readonly string[],
  definedHabitNames: string[],
  toolCtx: ToolExecutionContext,
  executedTools: ExecutedToolRecord[],
  streamHooks?: GraphStreamHooks,
): {
  tools: StructuredToolInterface[];
  executeByName: (
    toolName: string,
    args: Record<string, unknown>,
  ) => Promise<unknown>;
} {
  if (allowedToolNames.length === 0) {
    return {
      tools: [],
      executeByName: async (toolName) => ({
        error: `Tool "${toolName}" is not permitted for this agent.`,
      }),
    };
  }

  const allowedSet = new Set(allowedToolNames);
  const defsByName = new Map(
    getJarvisTools(definedHabitNames).map((d) => [d.function.name, d]),
  );

  const executeByName = async (
    toolName: string,
    args: Record<string, unknown>,
  ): Promise<unknown> => {
    if (!allowedSet.has(toolName)) {
      return {
        error: `Tool "${toolName}" is outside this specialist agent's scope.`,
      };
    }

    const start = performance.now();
    streamHooks?.onToolStart?.(toolName);
    let ok = true;
    let result: unknown;

    try {
      if (toolName === "proposePersonaDiff") {
        const parsed = proposePersonaDiffArgsSchema.parse(args);
        const activePersona = await getActivePersona();
        const proposal = await generateMetaPromptProposal(
          activePersona.systemPrompt,
          parsed.instruction,
        );
        result = {
          proposed: true,
          currentVersion: activePersona.version,
          changeSummary: proposal.changeSummary,
          proposedPromptPreview: proposal.systemPrompt.slice(0, 600),
          note: "Persona diff generated via persona-repository.ts without auto-activating.",
        };
      } else {
        result = await dispatchTool(toolName, JSON.stringify(args), toolCtx);
      }

      if (
        result &&
        typeof result === "object" &&
        (("error" in result &&
          Boolean((result as { error?: unknown }).error)) ||
          ("ok" in result && (result as { ok?: boolean }).ok === false))
      ) {
        ok = false;
      }
    } catch (err) {
      ok = false;
      result = {
        error:
          err instanceof Error
            ? err.message
            : "Tool execution or parameter validation failed.",
      };
    }

    const latencyMs =
      result &&
      typeof result === "object" &&
      typeof (result as { latencyMs?: unknown }).latencyMs === "number"
        ? (result as { latencyMs: number }).latencyMs
        : Math.round(performance.now() - start);

    streamHooks?.onToolDone?.(toolName, latencyMs, ok);
    executedTools.push({
      name: toolName,
      args,
      result,
      latencyMs,
    });

    return result;
  };

  const tools: StructuredToolInterface[] = [];

  for (const name of allowedToolNames) {
    const def = defsByName.get(name);
    const description =
      name === "proposePersonaDiff"
        ? "Generates a persona system-prompt revision diff proposal using persona-repository.ts without overwriting the active persona."
        : def?.function.description;
    if (!description) continue;

    const schema = getToolZodSchema(name, definedHabitNames);
    tools.push(
      tool(
        async (input) => {
          const out = await executeByName(
            name,
            (input ?? {}) as Record<string, unknown>,
          );
          return JSON.stringify(out);
        },
        {
          name,
          description,
          schema,
        },
      ),
    );
  }

  return { tools, executeByName };
}
