/**
 * @file telegram-templates.ts
 * @description Uniform Telegram HTML card templates for JARVIS briefings, pending proposals,
 *              due reminders / proactive nudges, career job scout shortlists, and local runner alerts.
 *              Every interpolated field is ID-scrubbed and HTML-escaped before wrapping in tags.
 *
 * @responsibilities
 * - Build HTML-safe Telegram cards with zero leaked internal IDs and zero raw markdown syntax.
 * - Support ScheduleWindow briefings, rich Morning Command Briefings, Proposals, Reminders/Nudges,
 *   Career Shortlists, and Local Runner status alerts.
 *
 * @dependencies
 * - src/server/jarvis/formatters/outbound-formatter.ts: escapeTelegramHtml, stripInternalIds
 *
 * @usedBy
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/jarvis/telegram-webhook.ts
 * - src/server/jarvis/proactive-nudge-service.ts
 * - src/server/jarvis/jobs/job-scout.ts
 * - src/app/api/jarvis/jobs/runner/[id]/report/route.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { escapeTelegramHtml, stripInternalIds } from "./outbound-formatter";

function safeHtmlText(value: string | null | undefined): string {
  if (!value) return "";
  return escapeTelegramHtml(stripInternalIds(value));
}

function safeHtmlAttr(value: string): string {
  return escapeTelegramHtml(value.trim()).replace(/"/g, "&quot;");
}

export interface MorningBriefingPriorityItem {
  title: string;
  area?: string | null;
}

export interface MorningBriefingCardInput {
  header?: string;
  dateLabel?: string;
  priorities?: MorningBriefingPriorityItem[];
  habits?: string[];
  habitsLoggedCount?: number;
  habitsTotalCount?: number;
  nextAction?: string | null;
}

/**
 * Formats the structured Morning Command Briefing Telegram HTML card.
 */
export function buildMorningBriefingCard(
  input: MorningBriefingCardInput,
): string {
  const header = safeHtmlText(input.header || "MORNING COMMAND BRIEFING");
  const lines: string[] = [`<b>${header}</b>`];

  if (input.dateLabel) {
    lines.push(`<i>${safeHtmlText(input.dateLabel)}</i>`);
  }

  if (input.priorities && input.priorities.length > 0) {
    lines.push("", "<b>Top Priorities</b>");
    for (const item of input.priorities) {
      const title = safeHtmlText(item.title);
      if (!title) continue;
      const areaSuffix = item.area
        ? ` <i>(${safeHtmlText(item.area)})</i>`
        : "";
      lines.push(`• ${title}${areaSuffix}`);
    }
  }

  if (input.habits && input.habits.length > 0) {
    const habitNames = input.habits
      .map((h) => safeHtmlText(h))
      .filter(Boolean)
      .join(" · ");
    if (habitNames) {
      const total = input.habitsTotalCount ?? input.habits.length;
      const done = input.habitsLoggedCount ?? 0;
      lines.push(
        "",
        "<b>Habits Today</b>",
        `• ${habitNames} <i>(${done}/${total} logged)</i>`,
      );
    }
  }

  if (input.nextAction) {
    lines.push("", `<b>Next Action:</b> ${safeHtmlText(input.nextAction)}`);
  }

  return lines.join("\n").trim();
}

export interface ScheduleWindowCardInput {
  name: string;
  daysLabel: string;
  timeLabel: string;
  matchingHabitName?: string | null;
  priorities?: MorningBriefingPriorityItem[];
  nextAction?: string | null;
}

/**
 * Formats a ScheduleWindow notification card strictly from stored window attributes.
 */
export function buildScheduleWindowCard(
  input: ScheduleWindowCardInput,
): string {
  const lines: string[] = [
    `🗓️ <b>JARVIS · ${safeHtmlText(input.name)}</b>`,
    "",
    `• Days: ${safeHtmlText(input.daysLabel)}`,
    `• Time: ${safeHtmlText(input.timeLabel)}`,
  ];

  if (input.priorities && input.priorities.length > 0) {
    lines.push("", "<b>Focus</b>");
    for (const item of input.priorities) {
      const title = safeHtmlText(item.title);
      if (!title) continue;
      const areaSuffix = item.area
        ? ` <i>(${safeHtmlText(item.area)})</i>`
        : "";
      lines.push(`• ${title}${areaSuffix}`);
    }
  }

  if (input.matchingHabitName) {
    lines.push(
      "",
      `Did you complete <b>${safeHtmlText(input.matchingHabitName)}</b> today?`,
    );
  }

  if (input.nextAction) {
    lines.push("", `<b>Next Action:</b> ${safeHtmlText(input.nextAction)}`);
  }

  return lines.join("\n").trim();
}

const PROPOSAL_BADGE_BY_KIND: Record<string, string> = {
  log_expense: "EXPENSE PROPOSAL",
  log_loan_payment: "LOAN PAYMENT PROPOSAL",
  void_finance_entry: "VOID ENTRY PROPOSAL",
  reset_loan_payments: "LOAN RESET PROPOSAL",
  update_goal: "GOAL UPDATE",
  update_schedule: "SCHEDULE UPDATE",
  log_habit: "HABIT CHECK-IN",
  create_task: "TASK PROPOSAL",
  create_reminder: "REMINDER PROPOSAL",
  goal_blueprint: "GOAL BLUEPRINT",
};

export interface PendingProposalCardInput {
  kind?: string | null;
  summary: string;
  impactPreview?: string | null;
}

/**
 * Formats a Telegram HTML card for a pending JarvisProposal without exposing proposal IDs.
 */
export function buildPendingProposalCard(
  input: PendingProposalCardInput,
): string {
  const badge =
    (input.kind && PROPOSAL_BADGE_BY_KIND[input.kind.trim().toLowerCase()]) ||
    "PENDING APPROVAL";

  const lines: string[] = [
    `📝 <b>${safeHtmlText(badge)}</b>`,
    "",
    `• ${safeHtmlText(input.summary)}`,
  ];

  if (input.impactPreview) {
    lines.push(`<i>${safeHtmlText(input.impactPreview)}</i>`);
  }

  return lines.join("\n").trim();
}

export interface ReminderNudgeCardInput {
  kind: "reminder" | "task_due" | "habit_nudge" | "drift";
  title: string;
  body: string;
  dueTimeIst?: string | null;
  rationale?: string | null;
}

/**
 * Formats a due reminder or proactive nudge card in clean Telegram HTML.
 */
export function buildReminderNudgeCard(input: ReminderNudgeCardInput): string {
  const icon =
    input.kind === "reminder"
      ? "⏰"
      : input.kind === "task_due"
        ? "📌"
        : input.kind === "drift"
          ? "🧭"
          : "⚡";

  const lines: string[] = [`${icon} <b>${safeHtmlText(input.title)}</b>`];

  if (input.dueTimeIst) {
    lines.push(`<i>Due: ${safeHtmlText(input.dueTimeIst)}</i>`);
  }

  const cleanBody = safeHtmlText(input.body);
  if (cleanBody) {
    lines.push("", cleanBody);
  }

  if (input.rationale) {
    lines.push("", `<i>${safeHtmlText(input.rationale)}</i>`);
  }

  return lines.join("\n").trim();
}

export interface CareerShortlistCardInput {
  company: string;
  role: string;
  matchScore: number;
  atsPlatform?: string | null;
  location?: string | null;
  sourceUrl: string;
}

/**
 * Formats a Career Job Scout shortlist card with clickable link and zero raw IDs.
 */
export function buildCareerShortlistCard(
  input: CareerShortlistCardInput,
): string {
  const score = Math.max(0, Math.min(100, Math.round(input.matchScore)));
  const lines: string[] = [
    `🎯 <b>CAREER SHORTLIST · ${score}% MATCH</b>`,
    `<b>${safeHtmlText(input.company)}</b> — ${safeHtmlText(input.role)}`,
  ];

  const metaParts: string[] = [];
  if (input.location) metaParts.push(safeHtmlText(input.location));
  if (input.atsPlatform) metaParts.push(safeHtmlText(input.atsPlatform));
  if (metaParts.length > 0) {
    lines.push(`• ${metaParts.join(" · ")}`);
  }

  if (input.sourceUrl) {
    lines.push(
      `• <a href="${safeHtmlAttr(input.sourceUrl)}">View Career Page</a>`,
    );
  }

  return lines.join("\n").trim();
}

export interface RunnerAlertCardInput {
  status: "applied_auto" | "needs_attention";
  role: string;
  company: string;
  confirmationId?: string | null;
  notes?: string | null;
}

/**
 * Formats a Local MacBook Runner completion / attention alert in Telegram HTML.
 */
export function buildRunnerAlertCard(input: RunnerAlertCardInput): string {
  if (input.status === "applied_auto") {
    const lines = [
      "✅ <b>Applied via Local Runner</b>",
      `<b>${safeHtmlText(input.role)}</b> at <b>${safeHtmlText(input.company)}</b>`,
    ];
    if (input.confirmationId) {
      lines.push(`• Ref: <code>${safeHtmlText(input.confirmationId)}</code>`);
    }
    return lines.join("\n");
  }

  const fallbackNote = "CAPTCHA / login gate detected; review tab in Chrome.";
  return [
    "⏸️ <b>Runner Needs Attention</b>",
    `<b>${safeHtmlText(input.role)}</b> at <b>${safeHtmlText(input.company)}</b>`,
    `• ${safeHtmlText(input.notes || fallbackNote)}`,
  ].join("\n");
}
