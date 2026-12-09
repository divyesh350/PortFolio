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

import { resolveAssistantName } from "@/lib/assistant-name";
import {
  buildHabitActionChips,
  buildProposalActionChips,
  buildTaskActionChips,
  escapeTelegramHtml,
  mergeActionChips,
  sanitizeActionChipLabel,
  stripInternalIds,
  type ActionChip,
} from "./outbound-formatter";
import type {
  TelegramFlexibleReplyMarkup,
  TelegramKeyboardButton,
} from "../telegram-service";

const TELEGRAM_CALLBACK_MAX_BYTES = 64;

/**
 * Encodes a habit action callback_data string (`habit:mark:<encoded>` or `habit:unmark:<encoded>`)
 * strictly within Telegram's 64-byte UTF-8 limit.
 */
export function encodeTelegramHabitCallbackData(
  prefix: "habit:mark:" | "habit:unmark:",
  habitName: string,
): string {
  const clean = stripInternalIds(habitName).replace(/\s+/g, " ").trim();
  const codepoints = Array.from(clean);
  while (codepoints.length > 0) {
    const candidate = codepoints.join("").trimEnd();
    if (!candidate) break;
    const encoded = `${prefix}${encodeURIComponent(candidate)}`;
    if (Buffer.byteLength(encoded, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES) {
      return encoded;
    }
    codepoints.pop();
  }
  return `${prefix}habit`;
}

/**
 * Decodes `habit:mark:<encoded>` or `habit:unmark:<encoded>` back into a trimmed habit name.
 */
export function decodeTelegramHabitCallbackData(
  prefix: "habit:mark:" | "habit:unmark:",
  callbackData: string,
): string {
  const raw = callbackData.slice(prefix.length);
  try {
    return decodeURIComponent(raw).trim();
  } catch {
    return raw.trim();
  }
}

function actionChipToTelegramButton(
  chip: ActionChip,
): TelegramKeyboardButton | null {
  const text = sanitizeActionChipLabel(chip.label, 34);
  if (!text) return null;

  switch (chip.kind) {
    case "task_complete": {
      const data = `task:done:${chip.taskId}`;
      return Buffer.byteLength(data, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES
        ? { text, callback_data: data }
        : null;
    }
    case "task_not_done": {
      const data = `task:todo:${chip.taskId}`;
      return Buffer.byteLength(data, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES
        ? { text, callback_data: data }
        : null;
    }
    case "habit_mark":
      return {
        text,
        callback_data: encodeTelegramHabitCallbackData(
          "habit:mark:",
          chip.habitName,
        ),
      };
    case "habit_unmark":
      return {
        text,
        callback_data: encodeTelegramHabitCallbackData(
          "habit:unmark:",
          chip.habitName,
        ),
      };
    case "proposal_approve": {
      const data = `prop:approve:${chip.proposalId}`;
      return Buffer.byteLength(data, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES
        ? { text, callback_data: data }
        : null;
    }
    case "proposal_reject": {
      const data = `prop:reject:${chip.proposalId}`;
      return Buffer.byteLength(data, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES
        ? { text, callback_data: data }
        : null;
    }
    case "gmail_open_draft":
      return chip.draftUrl ? { text, url: chip.draftUrl } : null;
    case "retry_turn": {
      const refId = chip.id.startsWith("retry_turn:")
        ? chip.id.slice("retry_turn:".length)
        : chip.id;
      const data = `retry:${refId}`;
      return Buffer.byteLength(data, "utf8") <= TELEGRAM_CALLBACK_MAX_BYTES
        ? { text, callback_data: data }
        : null;
    }
    case "browser_open_external":
      return chip.url ? { text, url: chip.url } : null;
    case "browser_start_docker":
    case "open_route":
      return null;
  }
}

/**
 * Converts `ActionChip[]` into a scannable Telegram inline keyboard (max 2 buttons per row,
 * max 6 buttons total) with every `callback_data` guaranteed <= 64 UTF-8 bytes.
 */
export function buildActionChipsReplyMarkup(
  chips: ReadonlyArray<ActionChip>,
  maxButtons = 6,
): TelegramFlexibleReplyMarkup | undefined {
  const deduped = mergeActionChips([chips], maxButtons);
  const buttons: TelegramKeyboardButton[] = [];
  for (const chip of deduped) {
    const btn = actionChipToTelegramButton(chip);
    if (btn) buttons.push(btn);
  }
  if (buttons.length === 0) return undefined;

  const rows: TelegramKeyboardButton[][] = [];
  for (let i = 0; i < buttons.length; i += 2) {
    rows.push(buttons.slice(i, i + 2));
  }
  return { inline_keyboard: rows };
}

export {
  buildHabitActionChips,
  buildProposalActionChips,
  buildTaskActionChips,
};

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

function formatAssistantSignatureLine(assistantName?: string | null): string {
  const cleanName = resolveAssistantName(assistantName);
  return `<i>— ${safeHtmlText(cleanName)}</i>`;
}

export interface MorningBriefingCardInput {
  header?: string;
  dateLabel?: string;
  priorities?: MorningBriefingPriorityItem[];
  habits?: string[];
  habitsLoggedCount?: number;
  habitsTotalCount?: number;
  nextAction?: string | null;
  assistantName?: string | null;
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

  lines.push("", formatAssistantSignatureLine(input.assistantName));

  return lines.join("\n").trim();
}

export interface ScheduleWindowCardInput {
  name: string;
  daysLabel: string;
  timeLabel: string;
  matchingHabitName?: string | null;
  priorities?: MorningBriefingPriorityItem[];
  nextAction?: string | null;
  assistantName?: string | null;
}

/**
 * Formats a ScheduleWindow notification card strictly from stored window attributes.
 */
export function buildScheduleWindowCard(
  input: ScheduleWindowCardInput,
): string {
  const assistantLabel = safeHtmlText(
    resolveAssistantName(input.assistantName),
  );
  const lines: string[] = [
    `🗓️ <b>${assistantLabel} · ${safeHtmlText(input.name)}</b>`,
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

  lines.push("", formatAssistantSignatureLine(input.assistantName));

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
  assistantName?: string | null;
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

  lines.push("", formatAssistantSignatureLine(input.assistantName));

  return lines.join("\n").trim();
}

export interface ReminderNudgeCardInput {
  kind: "reminder" | "task_due" | "habit_nudge" | "drift";
  title: string;
  body: string;
  dueTimeIst?: string | null;
  rationale?: string | null;
  assistantName?: string | null;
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

  lines.push("", formatAssistantSignatureLine(input.assistantName));

  return lines.join("\n").trim();
}

export interface CareerShortlistCardInput {
  company: string;
  role: string;
  matchScore: number;
  atsPlatform?: string | null;
  location?: string | null;
  sourceUrl: string;
  assistantName?: string | null;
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

  lines.push("", formatAssistantSignatureLine(input.assistantName));

  return lines.join("\n").trim();
}

export interface RunnerAlertCardInput {
  status: "applied_auto" | "needs_attention";
  role: string;
  company: string;
  confirmationId?: string | null;
  notes?: string | null;
  assistantName?: string | null;
}

/**
 * Formats a Local MacBook Runner completion / attention alert in Telegram HTML.
 */
export function buildRunnerAlertCard(input: RunnerAlertCardInput): string {
  const signature = formatAssistantSignatureLine(input.assistantName);
  if (input.status === "applied_auto") {
    const lines = [
      "✅ <b>Applied via Local Runner</b>",
      `<b>${safeHtmlText(input.role)}</b> at <b>${safeHtmlText(input.company)}</b>`,
    ];
    if (input.confirmationId) {
      lines.push(`• Ref: <code>${safeHtmlText(input.confirmationId)}</code>`);
    }
    lines.push("", signature);
    return lines.join("\n");
  }

  const fallbackNote = "CAPTCHA / login gate detected; review tab in Chrome.";
  return [
    "⏸️ <b>Runner Needs Attention</b>",
    `<b>${safeHtmlText(input.role)}</b> at <b>${safeHtmlText(input.company)}</b>`,
    `• ${safeHtmlText(input.notes || fallbackNote)}`,
    "",
    signature,
  ].join("\n");
}
