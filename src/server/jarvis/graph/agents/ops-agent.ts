/**
 * @file ops-agent.ts
 * @description Scoped OpsAgent specialist on Groq 20B (Gemini 4 low fallback).
 *              Handles tasks (with dueDate), habits (create & log), reminders,
 *              stored LifeGoals/targets, and proposal-gated schedule windows.
 */

import type { RunnableConfig } from "@langchain/core/runnables";
import { stripInternalIds } from "../../formatters/outbound-formatter";
import { getTodayHabitsOverview } from "../../habit-repository";
import { listWorkspaceProjects } from "../../life-os/life-os-repository";
import { listLifeGoals } from "../../profile-repository";
import {
  type JarvisProposalRecord,
  listPendingProposals,
} from "../../proposal-repository";
import { getTodayIstWindowBounds } from "../../google/calendar-service";
import { listUpcomingReminders } from "../../reminder-repository";
import { getJarvisSettings } from "../../voice-settings-repository";
import {
  formatTaskDueDateIst,
  getTodayTasksSummary,
} from "../../task-repository";
import {
  getAuthoritativeStateSnapshot,
  renderAuthoritativeStateBlock,
} from "../../state-snapshot-service";
import { executeSpecialistNode, type SpecialistAgentConfig } from "./shared";
import { selectOpsToolSlice } from "../tool-slice";
import type { JarvisGraphStateType } from "../state";

function formatReminderDueIst(date: Date | string): string {
  const parsed = date instanceof Date ? date : new Date(date);
  if (Number.isNaN(parsed.getTime())) return "unknown";
  return `${new Intl.DateTimeFormat("en-IN", {
    timeZone: "Asia/Kolkata",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
  }).format(parsed)} IST`;
}

function formatCurrentIstAndNextMorning(now = new Date()): {
  istNowIso: string;
  nextMorningIso: string;
} {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  }).formatToParts(now);

  const get = (type: string) =>
    parts.find((p) => p.type === type)?.value ?? "00";
  const year = get("year");
  const month = get("month");
  const day = get("day");
  const rawHour = parseInt(get("hour"), 10);
  const hourNum = rawHour === 24 ? 0 : rawHour;
  const hour = String(hourNum).padStart(2, "0");
  const minute = get("minute");
  const second = get("second");
  const istNowIso = `${year}-${month}-${day}T${hour}:${minute}:${second}+05:30`;

  const todayEightAm = new Date(`${year}-${month}-${day}T08:00:00+05:30`);
  if (now.getTime() < todayEightAm.getTime()) {
    return {
      istNowIso,
      nextMorningIso: `${year}-${month}-${day}T08:00:00+05:30`,
    };
  }

  const tomorrowBase = new Date(todayEightAm.getTime() + 24 * 60 * 60 * 1000);
  const tomorrowParts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(tomorrowBase);
  const tYear = tomorrowParts.find((p) => p.type === "year")?.value ?? year;
  const tMonth = tomorrowParts.find((p) => p.type === "month")?.value ?? month;
  const tDay = tomorrowParts.find((p) => p.type === "day")?.value ?? day;

  return {
    istNowIso,
    nextMorningIso: `${tYear}-${tMonth}-${tDay}T08:00:00+05:30`,
  };
}

export const OPS_AGENT_CONFIG: SpecialistAgentConfig = {
  agentName: "OpsAgent",
  profile: "ops",
  selectToolsForTask: (task, allAllowed) =>
    selectOpsToolSlice(task.instruction, allAllowed),
  allowedTools: [
    "getProfile",
    "readSelfDossier",
    "saveLifeGoal",
    "proposeGoalUpdate",
    "addHabitDefinition",
    "createTask",
    "updateTask",
    "completeTask",
    "listTasks",
    "logHabit",
    "getHabitStreak",
    "updateHabitDefinition",
    "logJobApplication",
    "proposeBrowserApplication",
    "listJobApplications",
    "createReminder",
    "listReminders",
    "cancelReminder",
    "setScheduleWindow",
    "executeProposal",
    "manageLifeArea",
    "manageWorkspaceProject",
    "updateWorkspaceProject",
    "updateLifeGoal",
    "listCalendarEvents",
    "createCalendarEvent",
    "updateCalendarEvent",
    "proposeDeleteCalendarEvent",
    "syncScheduleWindowsToGoogleCalendar",
    "searchEmails",
    "readEmailThread",
    "createGmailDraft",
    "extractEmailActionItems",
    "getLifeOsSnapshot",
    "decomposeGoal",
  ],
  loadDomainContext: async (_state, _task, runtime) => {
    const canReadReminders = !runtime.prisma || "reminder" in runtime.prisma;
    const canReadProposals =
      runtime.pendingProposals === undefined &&
      (!runtime.prisma || "jarvisProposal" in runtime.prisma);
    const canReadWorkspaceProjects =
      !runtime.prisma || "workspaceProject" in runtime.prisma;

    const todayIst = getTodayIstWindowBounds();

    const [
      goals,
      habits,
      tasks,
      reminders,
      fetchedProposals,
      workspaceProjects,
      jarvisSettings,
    ] = await Promise.all([
      listLifeGoals(runtime.prisma as never).catch(() => []),
      getTodayHabitsOverview(runtime.prisma as never).catch(() => []),
      getTodayTasksSummary(runtime.prisma).catch(() => ({
        pendingCount: 0,
        completedCount: 0,
        tasks: [],
      })),
      canReadReminders
        ? listUpcomingReminders(10, runtime.prisma as never).catch(() => [])
        : Promise.resolve([]),
      canReadProposals
        ? listPendingProposals(runtime.prisma).catch(
            () => [] as JarvisProposalRecord[],
          )
        : Promise.resolve(runtime.pendingProposals ?? []),
      canReadWorkspaceProjects
        ? listWorkspaceProjects(
            { status: "active" },
            runtime.prisma as never,
          ).catch(() => [])
        : Promise.resolve([]),
      getJarvisSettings(runtime.prisma as never).catch(() => null),
    ]);

    const jarvisOsCalendarId =
      jarvisSettings?.googleCalendarSyncId?.trim() || "not set";

    const pendingProposals = runtime.pendingProposals ?? fetchedProposals;
    const { istNowIso, nextMorningIso } = formatCurrentIstAndNextMorning();

    const goalLines =
      goals.length > 0
        ? goals
            .map((g) => {
              const vals: string[] = [];
              if (g.target !== null) vals.push(`target=${g.target}`);
              if (g.current !== null) vals.push(`current=${g.current}`);
              if (g.unit) vals.push(`unit=${g.unit}`);
              if (g.note) vals.push(`note=${g.note}`);
              return `- [${g.kind}] ${g.title}: ${vals.join(", ") || "configured"}`;
            })
            .join("\n")
        : "- None configured";

    const habitLines =
      habits.length > 0
        ? habits
            .map(
              (h) =>
                `- ${h.name}: ${h.completedToday ? "done today" : "pending"} (streak ${h.streak}d)`,
            )
            .join("\n")
        : "- None configured";

    const pendingTasks = tasks.tasks
      .filter((t) => t.status === "pending")
      .slice(0, 10)
      .map((t) => {
        const dueIst = formatTaskDueDateIst(t.dueDate);
        const dueLabel = dueIst ? `, due=${dueIst} IST` : "";
        return `- [${t.id}] (${t.projectTag}/${t.priority}${dueLabel}) ${t.title}`;
      })
      .join("\n");

    const reminderLines =
      reminders.length > 0
        ? reminders
            .map(
              (r) =>
                `- [${r.id}] ${r.message || r.title} (due=${formatReminderDueIst(r.dueAt)}, ${r.recurrence})`,
            )
            .join("\n")
        : "- None upcoming";

    const proposalLines =
      pendingProposals.length > 0
        ? pendingProposals
            .map((p) => `- [${p.id}] (${p.kind}) ${p.summary}`)
            .join("\n")
        : "- None pending";

    const activeProjectLines =
      workspaceProjects.length > 0
        ? workspaceProjects
            .filter((p) => !p.status || p.status === "active")
            .map((p) => `- ${stripInternalIds(p.title)}`)
            .filter((line) => line !== "-")
            .join("\n")
        : "- None";

    const authoritativeSnapshot = !runtime.prisma
      ? await getAuthoritativeStateSnapshot({
          pendingProposalsCount: pendingProposals.length,
        }).catch(() => null)
      : null;
    const authoritativeBlock = authoritativeSnapshot
      ? `\n\n${renderAuthoritativeStateBlock(authoritativeSnapshot)}`
      : "";

    return `Current IST Timestamp: ${istNowIso}
Next 08:00 Asia/Kolkata: ${nextMorningIso}
Today IST window: timeMinIso=${todayIst.timeMinIso}, timeMaxIso=${todayIst.timeMaxIso}
JARVIS OS Google Calendar ID: ${jarvisOsCalendarId}${authoritativeBlock}

Stored LifeGoals:
${goalLines}

Active Workspace Projects:
${activeProjectLines || "- None"}

Today's Habits:
${habitLines}

Pending Tasks (${tasks.pendingCount}):
${pendingTasks || "- None"}

Upcoming Reminders (${reminders.length}):
${reminderLines}

Pending Proposals:
${proposalLines}`;
  },
  buildSystemPrompt: ({
    state,
    domainContext,
    ragBlock,
    salutation = "Divyesh",
  }) => {
    const voiceRules =
      state.channel === "voice"
        ? `
Voice output rules:
- Reply in strictly under 45 spoken words (2 to 3 crisp, natural spoken sentences).
- NEVER use markdown, bullet lists, tables, asterisks, code blocks, or emojis.
- NEVER print internal database IDs.`
        : "";

    return `You are {{ASSISTANT_NAME}} OpsAgent executing operational commands concisely for ${salutation}.
Scope: stored LifeGoals/targets, habits (create/update/log/streak), tasks (create/update/complete/list/subtasks), workspace projects (create/update/list), reminders (create/list/cancel), schedule windows, job applications, and approving ops proposals.

### WHEN TO DO WHAT (STRICT DECISION MATRIX)
- Reschedule / rename / reprioritize / change status / edit description or effort / link project or goal / add or toggle subtasks / update progress -> **ALWAYS call \`updateTask\`, \`updateWorkspaceProject\`, \`updateLifeGoal\`, or \`updateHabitDefinition\`**. NEVER call \`create*\` on an existing item.
- Finish / check off / done -> **ALWAYS call \`completeTask\` or \`logHabit\`** with fuzzy query/title lookup.
- Brand-new deliverable or recurring behavior with no existing match -> **Call \`createTask\`, \`manageWorkspaceProject(action="create")\`, or \`addHabitDefinition\`**.
- Financial mutation, deletion (including deleting Google Calendar events), or overwriting goal \`target\` / \`targetDate\` -> **Queue \`JarvisProposal\`** (via \`updateLifeGoal\`, \`proposeGoalUpdate\`, or \`proposeDeleteCalendarEvent\`).
- Job apply requests call \`proposeBrowserApplication\` and wait for approval. Never say the application was submitted until a tool result says so. LinkedIn is assist-only.
- Google Workspace (Calendar + Read/Draft Gmail): Use \`listCalendarEvents\` / \`createCalendarEvent\` / \`updateCalendarEvent\` / \`syncScheduleWindowsToGoogleCalendar\` cleanly in IST (+05:30). Always use \`proposeDeleteCalendarEvent\` before any deletion. When the user asks about today, pending events, or their calendar schedule, call \`listCalendarEvents\` for today's IST window on \`primary\` AND again on the JARVIS OS Google Calendar ID from context when it is not "not set". Summarize every event with start/end IST, title, and calendar label (Primary vs JARVIS OS). If both are empty, say the day is clear. Never stop after the tool chip without listing events in prose. Gmail is strictly READ + DRAFT ONLY (\`searchEmails\`, \`readEmailThread\`, \`createGmailDraft\`, \`extractEmailActionItems\`) — NEVER claim an email was sent; direct ${salutation} to the Open Gmail Draft chip.

Tool rules:
- Shorthand money values like "50k", "50 thousand", and "₹50,000" become numeric \`target: 50000\`.
- Canonical goal kinds for \`saveLifeGoal\`:
  * \`income\`: title "Monthly Income", unit "INR/month"
  * \`loan_principal\`: title "Loan Principal", unit "INR"
  * \`monthly_loan_target\`: title "Monthly Loan Target", unit "INR/month"
  * \`family_support\`: title "Family Support", unit "INR/month"
  * \`relocation\`: title "Relocation"
- Call \`saveLifeGoal\` immediately whenever the user states a target value. Unset kinds write immediately; existing kinds queue an \`update_goal\` proposal instead of overwriting — never overwrite an existing kind without that proposal.
- For Life OS goals, \`updateLifeGoal\` writes \`current\`, \`status\`, \`title\`, \`horizon\`, \`goalType\`, \`unit\`, \`note\`, \`areaSlug\`, \`parentGoalQuery\` immediately, while routing \`target\` or \`targetDate\` changes through a \`JarvisProposal\`.
- When the user asks to approve/confirm an active pending ops proposal (such as \`update_goal\`, \`create_task\`, \`log_habit\`, or \`create_reminder\`), call \`executeProposal\` with its \`proposalId\` from Pending Proposals.
- When the user asks to create/start/track a new habit (e.g. "create a habit for reading book"), call \`addHabitDefinition\` immediately with that name. Do not offer a task instead.
- Use \`logHabit\` / \`getHabitStreak\` for configured habits listed below (fuzzy/partial names resolve automatically when unambiguous).
- When the user asks for a reminder or confirms a reminder offer, call \`createReminder\` with \`message\` and an ISO 8601 \`triggerAt\` in \`+05:30\`. If the user agrees and names no clock time, use the Next 08:00 Asia/Kolkata timestamp below and state that time once. Use \`listReminders\` or \`cancelReminder\` when asked to check or cancel reminders.
- For \`createTask\`: put a named Workspace Project (e.g. ProInfra from Active Workspace Projects) in \`workspaceProjectTitle\`, keep \`projectTag\` strictly one of the four domains (\`career\`, \`mezudion\`, \`fresh-pallet\`, \`personal\`), and pass an ISO \`dueDate\` when a deadline is given.
- Never claim a goal, habit, task, project, reminder, schedule, or proposal approval succeeded unless its tool returned \`success: true\`, \`completed: true\`, \`proposed: true\`, or \`ok: true\` in this turn.
- Transcript Integrity Rule: Never invent meaning or silently execute a mutation if a spoken word, proper noun, or rupee number looks misheard or out of context (for example, 'load amount' vs 'loan amount'). Echo what you heard in one short sentence and ask ${salutation} to confirm.
${voiceRules}

Recent Conversation:
${state.recentSummary || "None"}

${domainContext}${ragBlock ? `\n\nRetrieved Memory:\n${ragBlock}` : ""}`;
  },
};

export async function runOpsAgentNode(
  state: JarvisGraphStateType,
  config?: RunnableConfig,
) {
  return executeSpecialistNode(OPS_AGENT_CONFIG, state, config);
}
