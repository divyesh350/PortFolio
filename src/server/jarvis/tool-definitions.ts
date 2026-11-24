/**
 * @file tool-definitions.ts
 * @description OpenAI function tool specifications and Zod parameter validators
 *              for the JARVIS Phase 2 bounded tool loop.
 *
 * @responsibilities
 * - Export JSON schema definitions for the 10 core JARVIS autonomous tools.
 * - Enforce parameter constraints (positive numbers for money, fixed habit names).
 * - Provide typed Zod parsers for tool call arguments.
 *
 * @dependencies
 * - zod: Schema parsing
 * - src/server/jarvis/life-targets.ts: Constants for habits, tags, statuses
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { z } from "zod";
import {
  FIXED_HABIT_NAMES,
  JOB_APPLICATION_STATUSES,
  PROJECT_TAGS,
} from "./life-targets";

export const JARVIS_TOOLS: Array<{
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: Record<string, unknown>;
  };
}> = [
  {
    type: "function",
    function: {
      name: "createTask",
      description:
        "Creates a new task with projectTag category (career, mezudion, fresh-pallet, personal) and priority.",
      parameters: {
        type: "object",
        properties: {
          title: { type: "string", description: "Clear actionable task title" },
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
              "Project domain tag (career, mezudion, fresh-pallet, personal)",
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
      description:
        "Logs completion of one of Divyesh's 5 core daily habits (Gym, Study, Protein, Spoken English, Micro-confidence).",
      parameters: {
        type: "object",
        properties: {
          habitName: {
            type: "string",
            enum: FIXED_HABIT_NAMES,
            description: "One of the 5 canonical habits",
          },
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
        "Returns the current consecutive daily completion streak for a habit.",
      parameters: {
        type: "object",
        properties: {
          habitName: {
            type: "string",
            enum: FIXED_HABIT_NAMES,
            description: "One of the 5 canonical habits",
          },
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
        "Logs a personal expense in Rupees. Stored accurately as integer paise.",
      parameters: {
        type: "object",
        properties: {
          amountRupees: {
            type: "number",
            description: "Positive amount in INR (e.g. 250, 1500)",
          },
          category: {
            type: "string",
            description: "Expense category (e.g. food, transit, study, cloud)",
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
        "Logs a loan principal payment in Rupees towards the ₹66,000 debt balance (target ₹15,000/mo). Stored as integer paise.",
      parameters: {
        type: "object",
        properties: {
          amountRupees: {
            type: "number",
            description: "Positive amount in INR (e.g. 5000, 15000)",
          },
          notes: {
            type: "string",
            description: "Optional payment notes (e.g. EMI installment 2)",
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
        "Returns financial overview: ₹66,000 loan balance, amount paid so far, remaining debt, current month income, loan, family, expenses, and savings.",
      parameters: {
        type: "object",
        properties: {},
      },
    },
  },
  {
    type: "function",
    function: {
      name: "logJobApplication",
      description:
        "Records an AI Engineer job application in the career pipeline.",
      parameters: {
        type: "object",
        properties: {
          company: { type: "string", description: "Company or startup name" },
          role: {
            type: "string",
            description:
              "Role title (e.g. AI Engineer, Full-Stack AI Developer)",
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
      description: "Lists job applications in the pipeline filtered by status.",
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
        "Creates a reminder alert for Divyesh with a message, triggerAt timestamp (ISO 8601 or date-time string), and recurrence (once, daily, weekly).",
      parameters: {
        type: "object",
        properties: {
          message: {
            type: "string",
            description: "What to remind Divyesh about",
          },
          triggerAt: {
            type: "string",
            description:
              "ISO date-time or timestamp string when the reminder is due (e.g. 2026-11-25T09:00:00+05:30)",
          },
          recurrence: {
            type: "string",
            enum: ["once", "daily", "weekly"],
            description:
              "Recurrence pattern: 'once', 'daily', or 'weekly' (default once)",
          },
        },
        required: ["message", "triggerAt"],
      },
    },
  },
];

// Zod schemas for tool argument validation
export const createTaskArgsSchema = z.object({
  title: z.string().min(1),
  description: z.string().optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]).optional(),
  projectTag: z.enum(PROJECT_TAGS).optional(),
});

export const completeTaskArgsSchema = z.object({
  taskId: z.string().optional(),
  query: z.string().optional(),
});

export const listTasksArgsSchema = z.object({
  status: z.string().optional(),
  projectTag: z.string().optional(),
});

export const logHabitArgsSchema = z.object({
  habitName: z.string(),
  completed: z.boolean().optional(),
  notes: z.string().optional(),
});

export const getHabitStreakArgsSchema = z.object({
  habitName: z.string(),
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
  message: z.string().min(1),
  triggerAt: z.string().min(1),
  recurrence: z.enum(["once", "daily", "weekly"]).optional(),
});
