export interface Area {
  id: string;
  slug: string;
  name: string;
  icon: string;
  colorToken: string;
  description?: string | null;
  sortOrder: number;
  isArchived: boolean;
}
export interface Goal {
  id: string;
  title: string;
  kind: string;
  target: number | null;
  current: number | null;
  unit?: string | null;
  note?: string | null;
  horizon: string;
  goalType: string;
  status: string;
  targetDate?: string | null;
  areaId?: string | null;
  parentGoalId?: string | null;
  progressPct?: number;
  driftDays?: number | null;
  area?: string | null;
}
export interface Project {
  id: string;
  title: string;
  summary?: string | null;
  status: string;
  priority: string;
  targetDate?: string | null;
  areaId?: string | null;
  goalId?: string | null;
}
export interface Habit {
  id: string;
  name: string;
  description?: string | null;
  targetDays: number;
  cadence: string;
  scheduledDays: string[];
  targetPerWeek: number;
  areaId?: string | null;
  goalId?: string | null;
  isActive: boolean;
  sortOrder: number;
}
export interface Task {
  startAt?: string | null;
  dependsOn?: string[];
  id: string;
  title: string;
  description?: string | null;
  status: string;
  priority: string;
  projectTag: string;
  dueDate?: string | null;
  estimatedMinutes?: number | null;
  workspaceProjectId?: string | null;
  goalId?: string | null;
  subtasks?: Array<{
    id: string;
    title: string;
    isCompleted: boolean;
    sortOrder: number;
  }>;
}
export interface FinanceBudget {
  id: string;
  category: string;
  monthlyLimitPaise: number;
  isActive: boolean;
}
export interface FinanceEntry {
  id: string;
  amount: number;
  amountPaise: number;
  type: string;
  category: string;
  description: string;
  date: string;
  voidedAt?: string | null;
  voidReason?: string | null;
}
export interface RecurringCommitment {
  id: string;
  title: string;
  category: string;
  amountPaise: number;
  dayOfMonth: number;
  isActive: boolean;
  note?: string | null;
}
export interface Schedule {
  id: string;
  name: string;
  kind: string;
  weekdays: string[];
  startTime: string;
  endTime?: string | null;
  isActive: boolean;
  isPaused: boolean;
  voiceBriefing: boolean;
  rationale?: string | null;
  skillSlug?: string | null;
  skillEffort?: string | null;
  lastRunAt?: string | null;
  lastRunStatus?: string | null;
}
export interface Reminder {
  id: string;
  title: string;
  message?: string | null;
  dueAt: string;
  recurrence: string;
  isCompleted: boolean;
  isPaused: boolean;
  rationale?: string | null;
  category: string;
  relatedTaskId?: string | null;
  relatedHabitName?: string | null;
  lastDispatchedAt?: string | null;
}
export interface Notification {
  id: string;
  dedupeKey: string;
  kind: string;
  title: string;
  body: string;
  priority: string;
  actionHref?: string | null;
  sourceType?: string | null;
  sourceId?: string | null;
  aiGenerated: boolean;
  webReadAt?: string | null;
  webDismissedAt?: string | null;
  telegramSentAt?: string | null;
  telegramError?: string | null;
  metadataJson?: Record<string, unknown> | null;
}
export const WEEKDAY_OPTIONS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
];
export const KIND_OPTIONS = [
  "personal",
  "career",
  "health",
  "finance",
  "learning",
];
export const HORIZON_OPTIONS = ["short", "mid", "long"];
export const GOAL_TYPE_OPTIONS = ["numeric", "milestone"];
export const PROJECT_STATUS_OPTIONS = [
  "active",
  "on_hold",
  "completed",
  "archived",
];
export const PRIORITY_OPTIONS = ["low", "medium", "high"];
export const CADENCE_OPTIONS = ["daily", "weekly", "custom"];
export const SCHEDULE_KIND_OPTIONS = ["briefing", "skill", "review"];
export const REMINDER_RECURRENCE_OPTIONS = [
  "once",
  "daily",
  "weekly",
  "monthly",
];
export const ENTRY_TYPE_OPTIONS = ["expense", "income"];
export const ENTRY_CATEGORY_OPTIONS = [
  "food",
  "transport",
  "shopping",
  "health",
  "education",
  "entertainment",
  "general",
];
export const ICON_OPTIONS = [
  "compass",
  "heart",
  "briefcase",
  "book-open",
  "dollar-sign",
  "brain",
  "target",
  "home",
];
export const COLOR_OPTIONS = [
  "gold",
  "red",
  "blue",
  "green",
  "purple",
  "orange",
];
