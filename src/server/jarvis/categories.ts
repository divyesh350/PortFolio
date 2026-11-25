/**
 * @file categories.ts
 * @description Domain category constants (task tags, job application pipeline statuses,
 *              finance entry types, weekdays) for JARVIS. Contains structural categories only,
 *              no personal life targets or schedules.
 *
 * @responsibilities
 * - Expose PROJECT_TAGS for task domain isolation.
 * - Expose JOB_APPLICATION_STATUSES for job pipeline stages.
 * - Expose FINANCE_ENTRY_TYPES for ledger entries.
 * - Expose WEEKDAYS for schedule window validation.
 *
 * @dependencies
 * - None
 *
 * @usedBy
 * - src/server/jarvis/tool-definitions.ts
 * - src/server/jarvis/task-repository.ts
 * - src/server/jarvis/job-repository.ts
 * - src/server/jarvis/profile-repository.ts
 * - src/components/admin/jarvis/*
 *
 * @author Divyesh
 * @created 2026-11-25
 */

export const PROJECT_TAGS = [
  "career",
  "mezudion",
  "fresh-pallet",
  "personal",
] as const;

export type ProjectTag = (typeof PROJECT_TAGS)[number];

export const JOB_APPLICATION_STATUSES = [
  "saved",
  "applied",
  "interview",
  "offer",
  "rejected",
] as const;

export type JobApplicationStatus = (typeof JOB_APPLICATION_STATUSES)[number];

export const FINANCE_ENTRY_TYPES = [
  "income",
  "expense",
  "loan_payment",
  "savings",
] as const;

export type FinanceEntryType = (typeof FINANCE_ENTRY_TYPES)[number];

export const WEEKDAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

export type Weekday = (typeof WEEKDAYS)[number];
