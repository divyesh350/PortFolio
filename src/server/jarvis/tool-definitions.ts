/**
 * @file tool-definitions.ts
 * @description OpenAI function tool specifications and Zod parameter validators
 *              for the JARVIS operator tool loop.
 *              Habit enums come dynamically from HabitDefinition; money writes and
 *              goal updates queue proposals; missing facts use askUser.
 *
 * @responsibilities
 * - Export dynamic tool definitions builder getJarvisTools(definedHabitNames).
 * - Provide strict Zod argument validators for all JARVIS tools.
 *
 * @dependencies
 * - zod: Schema parsing
 * - src/server/jarvis/categories.ts: PROJECT_TAGS, JOB_APPLICATION_STATUSES, WEEKDAYS
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { z } from "zod";
import { JOB_APPLICATION_STATUSES, PROJECT_TAGS, WEEKDAYS } from "./categories";

export interface JarvisToolDefinition {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}

export const GOAL_KINDS = [
  "loan_principal",
  "monthly_loan_target",
  "income",
  "family_support",
  "relocation",
  "career",
  "custom",
] as const;

/**
 * Builds the OpenAI function tool list using active user-defined habits from the database.
 */
export function getJarvisTools(
  definedHabitNames: string[] = [],
): JarvisToolDefinition[] {
  const habitParamSchema: Record<string, unknown> =
    definedHabitNames.length > 0
      ? {
          type: "string",
          enum: definedHabitNames,
          description: `One of the user's configured habits: ${definedHabitNames.join(", ")}`,
        }
      : {
          type: "string",
          description:
            "Name of a habit already defined by the user. Currently none are configured.",
        };

  const habitDescription =
    definedHabitNames.length > 0
      ? `Logs completion of one of the user's configured habits (${definedHabitNames.join(", ")}). Writes immediately once the habit exists.`
      : "Logs completion of a user-defined habit. Currently no habits exist — ask the user with askUser and add habits before logging.";

  return [
    {
      type: "function",
      function: {
        name: "askUser",
        description:
          "Asks the user a single concise question with 2 to 5 short clickable option labels when a personal goal, rupee amount, habit list, or schedule is missing or ambiguous. Does not write any goal or data.",
        parameters: {
          type: "object",
          properties: {
            question: {
              type: "string",
              description: "One crisp question to ask the user.",
            },
            options: {
              type: "array",
              items: { type: "string" },
              minItems: 2,
              maxItems: 5,
              description:
                "2 to 5 short option button labels (user can still type custom text below the buttons).",
            },
            topic: {
              type: "string",
              description:
                "Optional topic key such as loan_principal, income, habits, gym_schedule, study_schedule, or expense_amount.",
            },
          },
          required: ["question", "options"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "getProfile",
        description:
          "Returns all stored LifeGoals, HabitDefinitions, ScheduleWindows, and which core profile slots are still unset.",
        parameters: {
          type: "object",
          properties: {},
        },
      },
    },
    {
      type: "function",
      function: {
        name: "saveLifeGoal",
        description:
          "Saves a personal goal or target that the user explicitly answered or stated when that goal kind is currently unset. If a goal of that kind already exists, queues an update_goal proposal for user approval instead of overwriting.",
        parameters: {
          type: "object",
          properties: {
            kind: {
              type: "string",
              enum: GOAL_KINDS,
              description: "Goal slot category",
            },
            title: {
              type: "string",
              description:
                "Readable title (e.g. Loan Principal, Monthly Income)",
            },
            target: {
              type: "number",
              description: "Numeric target value (e.g. INR amount)",
            },
            current: {
              type: "number",
              description: "Optional current baseline value",
            },
            unit: {
              type: "string",
              description: "Optional unit such as INR, INR/month, or milestone",
            },
            note: {
              type: "string",
              description: "Optional note such as target timeline or city",
            },
          },
          required: ["kind", "title"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "addHabitDefinition",
        description:
          "Adds a user-named daily habit to HabitDefinition after the user explicitly named or confirmed it.",
        parameters: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description: "Habit name stated by the user",
            },
            description: {
              type: "string",
              description: "Optional short habit note or target description",
            },
            targetDays: {
              type: "number",
              description: "Weekly target days between 1 and 7 (default 7)",
            },
          },
          required: ["name"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "setScheduleWindow",
        description:
          "Saves a recurring schedule window with name, weekdays, and 24-hour HH:MM IST start time (and optional end time) explicitly confirmed by the user. If a window with that name already exists, queues an update_goal proposal instead.",
        parameters: {
          type: "object",
          properties: {
            name: {
              type: "string",
              description:
                "Window name described by the user (e.g. Morning Check-In, Gym, Sunday Review)",
            },
            kind: {
              type: "string",
              description:
                "Optional short category label for this window (e.g. routine, workout, focus, review; defaults to custom)",
            },
            weekdays: {
              type: "array",
              items: { type: "string", enum: WEEKDAYS },
              minItems: 1,
              description: "Active weekdays",
            },
            startTime: {
              type: "string",
              description: "24-hour IST start time HH:MM (e.g. 19:15)",
            },
            endTime: {
              type: "string",
              description: "Optional 24-hour IST end time HH:MM",
            },
            rationale: {
              type: "string",
              description:
                "Concise plain-English reason JARVIS created this schedule (e.g. 'Enforces evening gym consistency on Mon/Wed/Fri')",
            },
          },
          required: ["name", "weekdays", "startTime", "rationale"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "proposeGoalUpdate",
        description:
          "Creates a pending update_goal proposal to change an existing stored goal, habit target, or schedule window. Does not overwrite until approved.",
        parameters: {
          type: "object",
          properties: {
            targetType: {
              type: "string",
              enum: ["goal", "habit", "schedule"],
              description: "Which stored entity to update",
            },
            summary: {
              type: "string",
              description: "Plain sentence describing the proposed update",
            },
            kind: { type: "string" },
            title: { type: "string" },
            target: { type: "number" },
            current: { type: "number" },
            unit: { type: "string" },
            note: { type: "string" },
            name: { type: "string" },
            description: { type: "string" },
            targetDays: { type: "number" },
            weekdays: {
              type: "array",
              items: { type: "string", enum: WEEKDAYS },
            },
            startTime: { type: "string" },
            endTime: { type: "string" },
          },
          required: ["targetType", "summary"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "createTask",
        description:
          "Creates a new task requested in chat, optionally linked to an active Workspace Project (workspaceProjectTitle) or Goal (goalTitle), with domain projectTag (career, mezudion, fresh-pallet, personal), priority, and optional dueDate.",
        parameters: {
          type: "object",
          properties: {
            title: {
              type: "string",
              description: "Clear actionable task title",
            },
            description: {
              type: "string",
              description: "Optional extra task details",
            },
            priority: {
              type: "string",
              enum: ["low", "medium", "high", "urgent"],
              description: "Task priority level",
            },
            projectTag: {
              type: "string",
              enum: PROJECT_TAGS,
              description:
                "Domain tag ONLY (career, mezudion, fresh-pallet, personal). Never put a workspace project name here; use workspaceProjectTitle instead.",
            },
            workspaceProjectTitle: {
              type: "string",
              description:
                "Optional exact title of an active Life OS Workspace Project to link this task to (e.g. ProInfra).",
            },
            goalTitle: {
              type: "string",
              description:
                "Optional exact title of a Life OS Goal to link this task to.",
            },
            dueDate: {
              type: "string",
              description:
                "Optional due date as ISO 8601 date or date-time string (e.g. 2026-11-30 or 2026-11-30T18:00:00+05:30)",
            },
          },
          required: ["title"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "completeTask",
        description: "Marks a task as completed by taskId or matching title.",
        parameters: {
          type: "object",
          properties: {
            taskId: { type: "string", description: "Unique task ID if known" },
            query: {
              type: "string",
              description: "Task title keywords to search and complete",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "listTasks",
        description:
          "Lists active or completed tasks filtered by status or projectTag.",
        parameters: {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["all", "pending", "completed"],
              description: "Filter by status",
            },
            projectTag: {
              type: "string",
              enum: ["all", ...PROJECT_TAGS],
              description: "Filter by projectTag",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "logHabit",
        description: habitDescription,
        parameters: {
          type: "object",
          properties: {
            habitName: habitParamSchema,
            completed: {
              type: "boolean",
              description: "True if completed, false if missed (default true)",
            },
            notes: {
              type: "string",
              description: "Optional notes about the habit session",
            },
          },
          required: ["habitName"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "getHabitStreak",
        description:
          "Returns the current consecutive daily completion streak for a configured habit.",
        parameters: {
          type: "object",
          properties: {
            habitName: habitParamSchema,
          },
          required: ["habitName"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "logExpense",
        description:
          "Queues a personal expense proposal in Rupees for approval. Does NOT write to the ledger until approved. Must quote the exact rupee amount already stated by the user.",
        parameters: {
          type: "object",
          properties: {
            amountRupees: {
              type: "number",
              description: "Positive amount in INR stated by the user",
            },
            category: {
              type: "string",
              description:
                "Expense category (e.g. food, transit, study, cloud)",
            },
            description: {
              type: "string",
              description: "Brief description of the purchase",
            },
          },
          required: ["amountRupees", "category", "description"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "logLoanPayment",
        description:
          "Queues a loan principal payment proposal in Rupees for approval. Does NOT write to the ledger until approved. Must quote the exact rupee amount already stated by the user.",
        parameters: {
          type: "object",
          properties: {
            amountRupees: {
              type: "number",
              description: "Positive amount in INR stated by the user",
            },
            notes: {
              type: "string",
              description: "Optional payment notes",
            },
          },
          required: ["amountRupees"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "getFinanceSummary",
        description:
          "Returns financial overview using stored goals and recorded live (non-voided) transactions, including recent entry IDs, showing unset for unconfigured targets.",
        parameters: {
          type: "object",
          properties: {},
        },
      },
    },
    {
      type: "function",
      function: {
        name: "voidFinanceEntry",
        description:
          "Queues a proposal to soft-void an existing finance entry by entryId. Does NOT void the ledger entry until approved.",
        parameters: {
          type: "object",
          properties: {
            entryId: {
              type: "string",
              description: "ID of the live FinanceEntry from getFinanceSummary",
            },
            reason: {
              type: "string",
              description: "Reason for voiding the entry",
            },
          },
          required: ["entryId", "reason"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "resetLoanPayments",
        description:
          "Queues a proposal to void all live loan_payment rows so paid resets to ₹0. Does NOT reset the ledger until approved.",
        parameters: {
          type: "object",
          properties: {
            reason: {
              type: "string",
              description: "Reason for resetting recorded loan payments",
            },
          },
          required: ["reason"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "executeProposal",
        description:
          "Executes a pending JarvisProposal by proposalId inside an atomic database transaction. Only call when the user explicitly confirms approving that proposal. Returns { ok, updatedTotals } only when committed.",
        parameters: {
          type: "object",
          properties: {
            proposalId: {
              type: "string",
              description:
                "ID of the pending JarvisProposal to approve and execute",
            },
          },
          required: ["proposalId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "logJobApplication",
        description: "Records a job application in the career pipeline.",
        parameters: {
          type: "object",
          properties: {
            company: { type: "string", description: "Company or startup name" },
            role: {
              type: "string",
              description: "Role title",
            },
            status: {
              type: "string",
              enum: JOB_APPLICATION_STATUSES,
              description:
                "Pipeline status (saved, applied, interview, offer, rejected)",
            },
            notes: {
              type: "string",
              description: "Interview notes, contact, or job link",
            },
          },
          required: ["company", "role"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "listJobApplications",
        description:
          "Lists job applications in the pipeline filtered by status.",
        parameters: {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["all", ...JOB_APPLICATION_STATUSES],
              description: "Status filter",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "createReminder",
        description:
          "Creates a reminder alert requested in chat or voice with a message, triggerAt timestamp (ISO 8601), recurrence (once, daily, weekly), and optional category/task/habit links.",
        parameters: {
          type: "object",
          properties: {
            title: {
              type: "string",
              description:
                "Optional short label. The message is stored as the title when this is omitted.",
            },
            message: {
              type: "string",
              description: "What to remind the user about",
            },
            triggerAt: {
              type: "string",
              description:
                "ISO date-time string when the reminder is due (e.g. 2026-11-25T09:00:00+05:30)",
            },
            recurrence: {
              type: "string",
              enum: ["once", "daily", "weekly"],
              description:
                "Recurrence pattern: 'once', 'daily', or 'weekly' (default once)",
            },
            category: {
              type: "string",
              enum: ["general", "task", "habit", "finance"],
              description: "Optional category for the reminder",
            },
            relatedTaskId: {
              type: "string",
              description: "Optional JarvisTask ID linked to this reminder",
            },
            relatedHabitName: {
              type: "string",
              description:
                "Optional HabitDefinition name linked to this reminder",
            },
            rationale: {
              type: "string",
              description:
                "Concise plain-English reason JARVIS created this reminder (e.g. 'Prevents missing evening protein intake')",
            },
          },
          required: ["message", "triggerAt", "rationale"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "listReminders",
        description:
          "Lists scheduled reminders filtered by status (pending, completed, or all).",
        parameters: {
          type: "object",
          properties: {
            status: {
              type: "string",
              enum: ["pending", "completed", "all"],
              description: "Filter by reminder status (default pending)",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "cancelReminder",
        description:
          "Cancels/completes a pending reminder by reminderId or matching message/title query.",
        parameters: {
          type: "object",
          properties: {
            reminderId: {
              type: "string",
              description: "Unique reminder ID if known",
            },
            query: {
              type: "string",
              description: "Reminder text keywords to match and cancel",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "webSearch",
        description:
          "Searches the live web for up-to-date facts, documentation, news, or job listings via Firecrawl MCP.",
        parameters: {
          type: "object",
          properties: {
            query: {
              type: "string",
              description: "Web search query",
            },
            limit: {
              type: "number",
              description:
                "Maximum search results to return (1 to 10, default 5)",
            },
          },
          required: ["query"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "placesSearch",
        description:
          "Searches Google Places for local businesses. Use for cafes, clinics, and leads. requireNoWebsite keeps places that have no websiteUri. Never call a business verified as having no website.",
        parameters: {
          type: "object",
          properties: {
            textQuery: {
              type: "string",
              description: "What to search, such as cafes.",
            },
            includedType: {
              type: "string",
              description: "Optional Places type.",
            },
            location: { type: "string", description: "Area or city." },
            minRating: { type: "number" },
            pageSize: { type: "number", description: "1 to 20." },
            maxPages: { type: "number", description: "1 to 3." },
            requireNoWebsite: { type: "boolean" },
          },
          required: ["textQuery"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "proposeBrowserApplication",
        description:
          "Queues an approval card to apply to one job URL. Does not open a browser or submit. Use for career pages, Naukri, or LinkedIn assist.",
        parameters: {
          type: "object",
          properties: {
            sourceUrl: { type: "string" },
            jobApplicationId: { type: "string" },
            company: { type: "string" },
            role: { type: "string" },
            instruction: { type: "string" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "scrapeUrl",
        description:
          "Fetches and converts a webpage URL into clean markdown (capped at 6,000 chars) via Firecrawl MCP.",
        parameters: {
          type: "object",
          properties: {
            url: {
              type: "string",
              description: "Full http/https URL to scrape",
            },
          },
          required: ["url"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "manageLifeArea",
        description:
          "Creates a new Life Area or lists existing Life Areas. Areas organize goals, projects, and habits by domain (e.g. Health, Career, Finance).",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["create", "list"],
              description: "Whether to create a new area or list existing ones",
            },
            name: {
              type: "string",
              description: "Area name when action=create (e.g. Health, Career)",
            },
            icon: {
              type: "string",
              description: "Optional emoji icon (e.g. 🏃) for the area",
            },
            description: {
              type: "string",
              description: "Optional short description of the area",
            },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "manageWorkspaceProject",
        description:
          "Creates, updates, or lists Workspace Projects. Projects can be linked to a goal by title and an area by slug.",
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              enum: ["create", "update", "list"],
              description:
                "Create a project, update an existing one, or list all",
            },
            title: {
              type: "string",
              description:
                "Project title (required for create; identifies project to update)",
            },
            summary: {
              type: "string",
              description: "Optional short summary of the project",
            },
            status: {
              type: "string",
              enum: ["active", "paused", "completed", "archived"],
              description: "Project status",
            },
            priority: {
              type: "string",
              enum: ["low", "medium", "high", "urgent"],
              description: "Project priority",
            },
            goalTitle: {
              type: "string",
              description:
                "Goal title to link this project to (resolved by title)",
            },
            areaSlug: {
              type: "string",
              description: "Life Area slug to link this project to",
            },
          },
          required: ["action"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "getLifeOsSnapshot",
        description:
          "Returns areas, active goals with rollup percent, active project titles, today's tasks and habits. No internal ids in output.",
        parameters: {
          type: "object",
          properties: {},
        },
      },
    },
    {
      type: "function",
      function: {
        name: "decomposeGoal",
        description:
          "Queues a Goal Blueprint proposal: calls the AI Goal Architect to decompose a named goal into 2-3 projects, 3-5 tasks, and 1-2 habits. Returns the queued summary and card.",
        parameters: {
          type: "object",
          properties: {
            goalTitle: {
              type: "string",
              description: "Title of the Life OS goal to decompose",
            },
          },
          required: ["goalTitle"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "readSelfDossier",
        description:
          "Reads Divyesh's compiled Living Master Dossier (`jarvis-master-dossier.md`) on demand for deep identity rules, career stack, ventures, routines, and learned guardrails.",
        parameters: {
          type: "object",
          properties: {
            section: {
              type: "string",
              description:
                "Optional heading keyword filter (e.g. 'Career', 'Projects', 'Habits', 'Rules'). Omit for full dossier.",
            },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "updateTask",
        description:
          "Updates an existing task matched by ID or fuzzy title (rename, edit description, status, priority, dueDate, estimatedMinutes, link/unlink project or goal, add subtasks, or toggle a subtask). Never creates a duplicate task.",
        parameters: {
          type: "object",
          properties: {
            queryOrId: {
              type: "string",
              description:
                "Task title keywords or task ID to locate and update.",
            },
            title: { type: "string", description: "New task title." },
            description: {
              type: ["string", "null"],
              description: "Updated task description or null to clear.",
            },
            status: {
              type: "string",
              enum: ["backlog", "todo", "in_progress", "completed", "pending"],
              description: "Updated task status.",
            },
            priority: {
              type: "string",
              enum: ["low", "medium", "high", "urgent"],
              description: "Updated task priority.",
            },
            projectTag: {
              type: "string",
              enum: PROJECT_TAGS,
              description: "Updated domain tag.",
            },
            dueDate: {
              type: ["string", "null"],
              description:
                "Updated due date ISO string or natural date (e.g. '2026-12-05'), or null to clear.",
            },
            estimatedMinutes: {
              type: ["number", "null"],
              description:
                "Estimated effort in minutes (1-1440), or null to clear.",
            },
            projectQuery: {
              type: ["string", "null"],
              description:
                "Workspace project title/keywords to link, or null/empty to unlink.",
            },
            goalQuery: {
              type: ["string", "null"],
              description:
                "Life goal title/keywords to link, or null/empty to unlink.",
            },
            addSubtasks: {
              type: "array",
              items: { type: "string" },
              description: "List of new subtask titles to append to this task.",
            },
            toggleSubtaskTitle: {
              type: "string",
              description:
                "Subtask title/keywords to toggle completion on this task.",
            },
          },
          required: ["queryOrId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "updateWorkspaceProject",
        description:
          "Updates an existing Workspace Project matched by ID or fuzzy title (title, summary, status, priority, targetDate, goal link, or Life Area).",
        parameters: {
          type: "object",
          properties: {
            queryOrId: {
              type: "string",
              description: "Project title keywords or ID to locate.",
            },
            title: { type: "string" },
            summary: { type: ["string", "null"] },
            status: {
              type: "string",
              enum: ["planning", "active", "paused", "completed", "archived"],
            },
            priority: {
              type: "string",
              enum: ["low", "medium", "high", "urgent"],
            },
            targetDate: { type: ["string", "null"] },
            goalQuery: { type: ["string", "null"] },
            areaSlug: { type: ["string", "null"] },
          },
          required: ["queryOrId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "updateLifeGoal",
        description:
          "Updates a Life OS Goal matched by ID or fuzzy title. Writes current/status/title/horizon/goalType/unit/note/area/parentGoal immediately, while routing target or targetDate changes through an approval proposal.",
        parameters: {
          type: "object",
          properties: {
            queryOrId: {
              type: "string",
              description: "Goal title keywords or ID to locate.",
            },
            title: { type: "string" },
            horizon: { type: "string", enum: ["short", "mid", "long"] },
            goalType: {
              type: "string",
              enum: ["vision", "milestone", "numeric", "financial", "habit"],
            },
            status: {
              type: "string",
              enum: ["active", "on_track", "at_risk", "paused", "completed"],
            },
            targetDate: { type: ["string", "null"] },
            current: { type: ["number", "null"] },
            target: { type: ["number", "null"] },
            unit: { type: ["string", "null"] },
            note: { type: ["string", "null"] },
            areaSlug: { type: ["string", "null"] },
            parentGoalQuery: { type: ["string", "null"] },
          },
          required: ["queryOrId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "updateHabitDefinition",
        description:
          "Updates an existing HabitDefinition matched by fuzzy name (rename, cadence, scheduledDays, targetPerWeek, Life Area, linked goal, or isActive).",
        parameters: {
          type: "object",
          properties: {
            habitQuery: {
              type: "string",
              description: "Habit name or keywords to locate.",
            },
            name: { type: "string" },
            description: { type: ["string", "null"] },
            cadence: { type: "string", enum: ["daily", "weekdays", "custom"] },
            scheduledDays: {
              type: "array",
              items: { type: "string" },
              description: "Weekday keys (mon..sun) when cadence is custom.",
            },
            targetPerWeek: { type: "number" },
            areaSlug: { type: ["string", "null"] },
            goalQuery: { type: ["string", "null"] },
            isActive: { type: "boolean" },
          },
          required: ["habitQuery"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "listCalendarEvents",
        description:
          "Lists upcoming Google Calendar events in Asia/Kolkata (IST).",
        parameters: {
          type: "object",
          properties: {
            calendarId: { type: "string", description: "Default 'primary'" },
            timeMinIso: {
              type: "string",
              description: "Optional ISO start timestamp",
            },
            timeMaxIso: {
              type: "string",
              description: "Optional ISO end timestamp",
            },
            daysAhead: {
              type: "number",
              description: "Days ahead when bounds omitted (default 7)",
            },
            query: {
              type: "string",
              description: "Optional search text filter",
            },
            maxResults: { type: "number" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "createCalendarEvent",
        description:
          "Creates a new event on Google Calendar in Asia/Kolkata timezone.",
        parameters: {
          type: "object",
          properties: {
            summary: { type: "string", description: "Event title" },
            startIso: {
              type: "string",
              description: "ISO date or dateTime in +05:30",
            },
            endIso: {
              type: "string",
              description: "Optional ISO end date or dateTime",
            },
            description: { type: "string" },
            location: { type: "string" },
            calendarId: { type: "string" },
          },
          required: ["summary", "startIso"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "updateCalendarEvent",
        description:
          "Updates or reschedules an existing Google Calendar event using event ID or fuzzy title lookup.",
        parameters: {
          type: "object",
          properties: {
            eventQueryOrId: {
              type: "string",
              description: "Event title keywords or exact ID",
            },
            summary: { type: "string" },
            startIso: { type: "string" },
            endIso: { type: "string" },
            description: { type: "string" },
            location: { type: "string" },
            calendarId: { type: "string" },
          },
          required: ["eventQueryOrId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "proposeDeleteCalendarEvent",
        description:
          "Queues a JarvisProposal to delete a Google Calendar event. Never deletes without explicit user approval.",
        parameters: {
          type: "object",
          properties: {
            eventQueryOrId: {
              type: "string",
              description: "Event title keywords or ID",
            },
            reason: { type: "string" },
            calendarId: { type: "string" },
          },
          required: ["eventQueryOrId"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "syncScheduleWindowsToGoogleCalendar",
        description:
          "Syncs active JARVIS ScheduleWindows to a dedicated secondary 'JARVIS OS' Google Calendar.",
        parameters: {
          type: "object",
          properties: {},
        },
      },
    },
    {
      type: "function",
      function: {
        name: "searchEmails",
        description:
          "Searches Gmail threads (read-only) using standard Gmail query syntax like 'is:unread' or sender keywords.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string" },
            unreadOnly: { type: "boolean" },
            maxResults: { type: "number" },
          },
        },
      },
    },
    {
      type: "function",
      function: {
        name: "readEmailThread",
        description:
          "Reads and summarizes a Gmail thread by thread ID, session handle (e1), or subject/sender keywords.",
        parameters: {
          type: "object",
          properties: {
            threadIdOrQuery: { type: "string" },
          },
          required: ["threadIdOrQuery"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "createGmailDraft",
        description:
          "Creates a Gmail DRAFT ONLY (never sends emails) and emits an Open Gmail Draft ActionChip.",
        parameters: {
          type: "object",
          properties: {
            to: { type: "string" },
            subject: { type: "string" },
            body: { type: "string" },
            threadId: { type: "string" },
          },
          required: ["to", "subject", "body"],
        },
      },
    },
    {
      type: "function",
      function: {
        name: "extractEmailActionItems",
        description:
          "Scans unread/matching Gmail threads and extracts structured follow-up action items without writing tasks.",
        parameters: {
          type: "object",
          properties: {
            query: { type: "string" },
            unreadOnly: { type: "boolean" },
            maxResults: { type: "number" },
          },
        },
      },
    },
  ];
}

export const JARVIS_TOOLS = getJarvisTools();

// Zod schemas for tool argument validation
export const askUserArgsSchema = z.object({
  question: z.string().trim().min(3, "Question cannot be empty."),
  options: z
    .array(z.string().trim().min(1).max(64))
    .min(2, "Provide at least 2 options.")
    .max(5, "Provide at most 5 options."),
  topic: z.string().trim().optional(),
});

export const saveLifeGoalArgsSchema = z.object({
  kind: z.string().trim().min(1),
  title: z.string().trim().min(1),
  target: z.number().finite().nonnegative().optional(),
  current: z.number().finite().nonnegative().optional(),
  unit: z.string().trim().optional(),
  note: z.string().trim().optional(),
  horizon: z.enum(["short", "mid", "long"]).optional(),
  goalType: z
    .enum(["numeric", "financial", "milestone", "habit", "vision"])
    .optional(),
  areaSlug: z.string().trim().optional(),
  parentGoalTitle: z.string().trim().optional(),
  targetDate: z.string().trim().optional(),
});

export const addHabitDefinitionArgsSchema = z.object({
  name: z.string().trim().min(1),
  description: z.string().trim().optional(),
  targetDays: z.number().int().min(1).max(7).optional(),
});

export const setScheduleWindowArgsSchema = z.object({
  name: z.string().trim().min(1),
  kind: z.string().trim().min(1).default("custom"),
  weekdays: z.array(z.string().trim().min(1)).min(1),
  startTime: z
    .string()
    .trim()
    .regex(/^([01]?\d|2[0-3]):[0-5]\d$/),
  endTime: z
    .string()
    .trim()
    .regex(/^([01]?\d|2[0-3]):[0-5]\d$/)
    .optional(),
  rationale: z.string().trim().min(1).optional(),
});

export const proposeGoalUpdateArgsSchema = z.object({
  targetType: z.enum(["goal", "habit", "schedule"]),
  summary: z.string().trim().min(3),
  kind: z.string().trim().optional(),
  title: z.string().trim().optional(),
  target: z.number().finite().nonnegative().optional(),
  current: z.number().finite().nonnegative().optional(),
  unit: z.string().trim().optional(),
  note: z.string().trim().optional(),
  name: z.string().trim().optional(),
  description: z.string().trim().optional(),
  targetDays: z.number().int().min(1).max(7).optional(),
  weekdays: z.array(z.string().trim().min(1)).optional(),
  startTime: z.string().trim().optional(),
  endTime: z.string().trim().optional(),
  horizon: z.enum(["short", "mid", "long"]).optional(),
  goalType: z
    .enum(["numeric", "financial", "milestone", "habit", "vision"])
    .optional(),
  areaSlug: z.string().trim().optional(),
  parentGoalTitle: z.string().trim().optional(),
  targetDate: z.string().trim().optional(),
});

/**
 * Normalizes LLM-emitted createTask arguments before Zod validation:
 * - Drops null/undefined fields so optional schemas do not fail on `null`.
 * - Lowercases priority strings (e.g. "High" -> "high").
 * - Moves a non-domain projectTag (e.g. "ProInfra") into workspaceProjectTitle.
 */
function preprocessCreateTaskArgs(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return raw;
  }
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };

  for (const key of Object.keys(out)) {
    if (out[key] === null || out[key] === undefined) {
      delete out[key];
    }
  }

  if (typeof out.priority === "string") {
    const normalizedPriority = out.priority.trim().toLowerCase();
    if (normalizedPriority) {
      out.priority = normalizedPriority;
    } else {
      delete out.priority;
    }
  }

  if (typeof out.workspaceProjectTitle === "string") {
    const trimmed = out.workspaceProjectTitle.trim();
    if (trimmed) {
      out.workspaceProjectTitle = trimmed;
    } else {
      delete out.workspaceProjectTitle;
    }
  }

  if (typeof out.goalTitle === "string") {
    const trimmed = out.goalTitle.trim();
    if (trimmed) {
      out.goalTitle = trimmed;
    } else {
      delete out.goalTitle;
    }
  }

  if (typeof out.dueDate === "string" && !out.dueDate.trim()) {
    delete out.dueDate;
  }

  if (typeof out.projectTag === "string") {
    const rawTag = out.projectTag.trim();
    if (!rawTag) {
      delete out.projectTag;
    } else {
      const lowerTag = rawTag.toLowerCase();
      if ((PROJECT_TAGS as readonly string[]).includes(lowerTag)) {
        out.projectTag = lowerTag;
      } else {
        delete out.projectTag;
        if (
          typeof out.workspaceProjectTitle !== "string" ||
          !out.workspaceProjectTitle.trim()
        ) {
          out.workspaceProjectTitle = rawTag;
        }
      }
    }
  }

  return out;
}

const createTaskArgsBaseSchema = z.object({
  title: z.string().min(1).describe("Clear actionable task title"),
  description: z.string().optional().describe("Optional extra task details"),
  priority: z
    .enum(["low", "medium", "high", "urgent"])
    .optional()
    .describe("Task priority level"),
  projectTag: z
    .enum(PROJECT_TAGS)
    .optional()
    .describe(
      "Domain tag ONLY (career, mezudion, fresh-pallet, personal). Never put a workspace project name here; use workspaceProjectTitle instead.",
    ),
  dueDate: z
    .string()
    .optional()
    .describe(
      "Optional due date as ISO 8601 date or date-time string (e.g. 2026-11-30 or 2026-11-30T18:00:00+05:30)",
    ),
  workspaceProjectTitle: z
    .string()
    .trim()
    .optional()
    .describe(
      "Optional exact title of an active Life OS Workspace Project to link this task to (e.g. ProInfra).",
    ),
  goalTitle: z
    .string()
    .trim()
    .optional()
    .describe("Optional exact title of a Life OS Goal to link this task to."),
  subtasks: z
    .array(z.object({ title: z.string().trim().min(1).max(200) }))
    .max(20)
    .optional(),
});

export const createTaskArgsSchema = z.preprocess(
  preprocessCreateTaskArgs,
  createTaskArgsBaseSchema,
);

export const completeTaskArgsSchema = z.object({
  taskId: z.string().optional(),
  query: z.string().optional(),
});

export const listTasksArgsSchema = z.object({
  status: z.string().optional(),
  projectTag: z.string().optional(),
});

export const logHabitArgsSchema = z.object({
  habitName: z.string().trim().min(1),
  completed: z.boolean().optional(),
  notes: z.string().optional(),
});

export const getHabitStreakArgsSchema = z.object({
  habitName: z.string().trim().min(1),
});

export const logExpenseArgsSchema = z.object({
  amountRupees: z.number().positive("Amount must be greater than zero."),
  category: z.string().min(1),
  description: z.string().min(1),
});

export const logLoanPaymentArgsSchema = z.object({
  amountRupees: z.number().positive("Amount must be greater than zero."),
  notes: z.string().optional(),
});

export const voidFinanceEntryArgsSchema = z.object({
  entryId: z.string().trim().min(1, "entryId is required."),
  reason: z.string().trim().min(2, "Reason is required."),
});

export const resetLoanPaymentsArgsSchema = z.object({
  reason: z.string().trim().min(2, "Reason is required."),
});

export const executeProposalArgsSchema = z.object({
  proposalId: z.string().trim().min(1, "proposalId is required."),
});

export const logJobApplicationArgsSchema = z.object({
  company: z.string().min(1),
  role: z.string().min(1),
  status: z.enum(JOB_APPLICATION_STATUSES).optional(),
  notes: z.string().optional(),
});

export const listJobApplicationsArgsSchema = z.object({
  status: z.string().optional(),
});

export const createReminderArgsSchema = z.object({
  title: z.string().trim().min(1).optional(),
  message: z.string().min(1),
  triggerAt: z.string().min(1),
  recurrence: z.enum(["once", "daily", "weekly"]).optional(),
  category: z.enum(["general", "task", "habit", "finance"]).optional(),
  relatedTaskId: z.string().trim().optional(),
  relatedHabitName: z.string().trim().optional(),
  rationale: z.string().trim().min(1).optional(),
});

export const listRemindersArgsSchema = z.object({
  status: z.enum(["pending", "completed", "all"]).optional(),
});

export const cancelReminderArgsSchema = z.object({
  reminderId: z.string().trim().optional(),
  query: z.string().trim().optional(),
});

export const webSearchArgsSchema = z.object({
  query: z.string().trim().min(2, "Search query cannot be empty."),
  limit: z.number().int().min(1).max(10).optional(),
});

export const scrapeUrlArgsSchema = z.object({
  url: z
    .string()
    .trim()
    .url("Provide a valid http/https URL.")
    .refine(
      (value) => value.startsWith("http://") || value.startsWith("https://"),
      "URL must start with http:// or https://.",
    ),
});

export const readSelfDossierArgsSchema = z.object({
  section: z.string().trim().optional(),
});

export const manageLifeAreaArgsSchema = z.object({
  action: z.enum(["create", "list"]),
  name: z.string().trim().min(1).optional(),
  icon: z.string().trim().optional(),
  description: z.string().trim().optional(),
});

export const manageWorkspaceProjectArgsSchema = z.object({
  action: z.enum(["create", "update", "list"]),
  title: z.string().trim().optional(),
  summary: z.string().trim().optional(),
  status: z.enum(["active", "paused", "completed", "archived"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  goalTitle: z.string().trim().optional(),
  areaSlug: z.string().trim().optional(),
});

export const getLifeOsSnapshotArgsSchema = z.object({});

export const decomposeGoalArgsSchema = z.object({
  goalTitle: z.string().trim().min(1),
});

function preprocessPatchArgs(raw: unknown): unknown {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return raw;
  const out: Record<string, unknown> = { ...(raw as Record<string, unknown>) };
  for (const key of Object.keys(out)) {
    if (out[key] === undefined) {
      delete out[key];
    }
  }
  if (typeof out.priority === "string") {
    const p = out.priority.trim().toLowerCase();
    if (p) out.priority = p;
    else delete out.priority;
  }
  if (typeof out.status === "string") {
    const s = out.status.trim().toLowerCase();
    if (s) out.status = s;
    else delete out.status;
  }
  if (typeof out.horizon === "string") {
    const h = out.horizon.trim().toLowerCase();
    if (h) out.horizon = h;
    else delete out.horizon;
  }
  if (typeof out.cadence === "string") {
    const c = out.cadence.trim().toLowerCase();
    if (c) out.cadence = c;
    else delete out.cadence;
  }
  return out;
}

export const updateTaskArgsSchema = z.preprocess(
  preprocessPatchArgs,
  z.object({
    queryOrId: z.string().trim().min(1),
    title: z.string().trim().min(1).max(200).optional(),
    description: z.string().trim().max(4000).nullable().optional(),
    status: z
      .enum(["backlog", "todo", "in_progress", "completed", "pending"])
      .optional(),
    priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
    projectTag: z.enum(PROJECT_TAGS).optional(),
    dueDate: z.string().trim().nullable().optional(),
    estimatedMinutes: z.number().int().min(1).max(1440).nullable().optional(),
    projectQuery: z.string().trim().nullable().optional(),
    goalQuery: z.string().trim().nullable().optional(),
    addSubtasks: z.array(z.string().trim().min(1).max(200)).max(20).optional(),
    toggleSubtaskTitle: z.string().trim().min(1).max(200).optional(),
  }),
);

export const updateWorkspaceProjectArgsSchema = z.preprocess(
  preprocessPatchArgs,
  z.object({
    queryOrId: z.string().trim().min(1),
    title: z.string().trim().min(1).max(140).optional(),
    summary: z.string().trim().max(1000).nullable().optional(),
    status: z
      .enum(["planning", "active", "paused", "completed", "archived"])
      .optional(),
    priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
    targetDate: z.string().trim().nullable().optional(),
    goalQuery: z.string().trim().nullable().optional(),
    areaSlug: z.string().trim().nullable().optional(),
  }),
);

export const updateLifeGoalArgsSchema = z.preprocess(
  preprocessPatchArgs,
  z.object({
    queryOrId: z.string().trim().min(1),
    title: z.string().trim().min(1).max(160).optional(),
    horizon: z.enum(["short", "mid", "long"]).optional(),
    goalType: z
      .enum(["vision", "milestone", "numeric", "financial", "habit"])
      .optional(),
    status: z
      .enum(["active", "on_track", "at_risk", "paused", "completed"])
      .optional(),
    targetDate: z.string().trim().nullable().optional(),
    current: z.number().finite().nullable().optional(),
    target: z.number().finite().nullable().optional(),
    unit: z.string().trim().max(40).nullable().optional(),
    note: z.string().trim().max(1000).nullable().optional(),
    areaSlug: z.string().trim().nullable().optional(),
    parentGoalQuery: z.string().trim().nullable().optional(),
  }),
);

export const updateHabitDefinitionArgsSchema = z.preprocess(
  preprocessPatchArgs,
  z.object({
    habitQuery: z.string().trim().min(1),
    name: z.string().trim().min(1).max(100).optional(),
    description: z.string().trim().max(400).nullable().optional(),
    cadence: z.enum(["daily", "weekdays", "custom"]).optional(),
    scheduledDays: z.array(z.string().trim().min(1)).max(7).optional(),
    targetPerWeek: z.number().int().min(1).max(7).optional(),
    areaSlug: z.string().trim().nullable().optional(),
    goalQuery: z.string().trim().nullable().optional(),
    isActive: z.boolean().optional(),
  }),
);

export const listCalendarEventsArgsSchema = z.object({
  calendarId: z.string().trim().optional(),
  timeMinIso: z.string().trim().optional(),
  timeMaxIso: z.string().trim().optional(),
  daysAhead: z.number().int().min(1).max(60).optional(),
  query: z.string().trim().optional(),
  maxResults: z.number().int().min(1).max(30).optional(),
});

export const createCalendarEventArgsSchema = z.object({
  summary: z.string().trim().min(1).max(200),
  startIso: z.string().trim().min(4),
  endIso: z.string().trim().min(4).optional(),
  description: z.string().trim().max(2000).optional(),
  location: z.string().trim().max(300).optional(),
  calendarId: z.string().trim().optional(),
});

export const updateCalendarEventArgsSchema = z.object({
  eventQueryOrId: z.string().trim().min(1),
  summary: z.string().trim().min(1).max(200).optional(),
  startIso: z.string().trim().min(4).optional(),
  endIso: z.string().trim().min(4).optional(),
  description: z.string().trim().max(2000).optional(),
  location: z.string().trim().max(300).optional(),
  calendarId: z.string().trim().optional(),
});

export const proposeDeleteCalendarEventArgsSchema = z.object({
  eventQueryOrId: z.string().trim().min(1),
  reason: z.string().trim().max(300).optional(),
  calendarId: z.string().trim().optional(),
});

export const syncScheduleWindowsToGoogleCalendarArgsSchema = z.object({});

export const searchEmailsArgsSchema = z.object({
  query: z.string().trim().optional(),
  unreadOnly: z.boolean().optional(),
  maxResults: z.number().int().min(1).max(8).optional(),
});

export const readEmailThreadArgsSchema = z.object({
  threadIdOrQuery: z.string().trim().min(1),
});

export const createGmailDraftArgsSchema = z.object({
  to: z.string().trim().min(3),
  subject: z.string().trim().min(1).max(250),
  body: z.string().trim().min(1).max(8000),
  threadId: z.string().trim().optional(),
});

export const extractEmailActionItemsArgsSchema = z.object({
  query: z.string().trim().optional(),
  unreadOnly: z.boolean().optional(),
  maxResults: z.number().int().min(1).max(8).optional(),
});

export const placesSearchArgsSchema = z.object({
  textQuery: z.string().trim().min(1).max(200),
  includedType: z.string().trim().max(80).optional(),
  location: z.string().trim().max(120).optional(),
  minRating: z.number().min(0).max(5).optional(),
  pageSize: z.number().int().min(1).max(20).optional(),
  maxPages: z.number().int().min(1).max(3).optional(),
  requireNoWebsite: z.boolean().optional(),
});

export const proposeBrowserApplicationArgsSchema = z.object({
  sourceUrl: z.string().trim().max(2000).optional(),
  jobApplicationId: z.string().trim().max(80).optional(),
  company: z.string().trim().max(160).optional(),
  role: z.string().trim().max(160).optional(),
  instruction: z.string().trim().max(500).optional(),
});
