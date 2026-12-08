/**
 * @file smart-template-engine.ts
 * @description Channel-aware Smart Template Engine for JARVIS v8.
 *              Selects structured mobile-first Telegram HTML or concise Web Markdown cards
 *              across 7 operator archetypes, guarantees zero exposed internal DB IDs,
 *              and generates interactive Task / Habit / Draft ActionChips.
 *
 * @responsibilities
 * - Format scannable cards for Telegram (HTML) and Web Command Center (Markdown).
 * - Support 7 template archetypes: DAILY_COMMAND_BRIEFING, TASK_ACTION_BOARD,
 *   HABIT_CHECKIN_CARD, GOAL_PROGRESS_REPORT, FINANCE_LEDGER_SUMMARY,
 *   COMMS_DIGEST_CARD, and CUSTOM_ADAPTIVE_CARD.
 * - Strip internal IDs from all prose and chip labels while retaining IDs safely in metadata.
 * - Avoid rendering empty/placeholder sections cleanly when optional data is absent.
 *
 * @dependencies
 * - src/server/jarvis/formatters/outbound-formatter: stripInternalIds, escapeTelegramHtml,
 *   formatOutboundMessage, buildTaskActionChips, buildHabitActionChips,
 *   buildGmailDraftActionChip, mergeActionChips, ActionChip
 * - src/server/jarvis/money: formatINR
 *
 * @usedBy
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/jarvis/proactive-nudge-service.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - tests/jarvis-v8-m2.test.ts
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { resolveAssistantName } from "@/lib/assistant-name";
import { formatINR } from "../money";
import {
  buildGmailDraftActionChip,
  buildHabitActionChips,
  buildTaskActionChips,
  escapeTelegramHtml,
  formatOutboundMessage,
  mergeActionChips,
  stripInternalIds,
  type ActionChip,
} from "./outbound-formatter";

export type SmartTemplateId =
  | "DAILY_COMMAND_BRIEFING"
  | "TASK_ACTION_BOARD"
  | "HABIT_CHECKIN_CARD"
  | "GOAL_PROGRESS_REPORT"
  | "FINANCE_LEDGER_SUMMARY"
  | "COMMS_DIGEST_CARD"
  | "CUSTOM_ADAPTIVE_CARD";

export interface TemplateTaskItem {
  id: string;
  title: string;
  status?: string;
  priority?: string;
  dueLabel?: string | null;
}

export interface TemplateHabitItem {
  name: string;
  completedToday: boolean;
  streak?: number;
  cadence?: string;
  date?: string;
}

export interface TemplateCalendarEventItem {
  title: string;
  startIst: string;
  endIst?: string;
  location?: string | null;
}

export interface TemplateEmailItem {
  sender: string;
  subject: string;
  snippet?: string;
  draftUrl?: string;
}

export interface TemplateGoalItem {
  title: string;
  progressPct: number;
  horizon?: string;
  status?: string;
  currentLabel?: string;
  targetLabel?: string;
}

export interface SmartTemplatePayloadMap {
  DAILY_COMMAND_BRIEFING: {
    assistantName?: string | null;
    salutation?: string;
    dateLabel?: string;
    tasks?: TemplateTaskItem[];
    habits?: TemplateHabitItem[];
    calendarEvents?: TemplateCalendarEventItem[];
    unreadEmails?: TemplateEmailItem[];
    topGoal?: TemplateGoalItem | null;
    extraChips?: ActionChip[];
  };
  TASK_ACTION_BOARD: {
    heading?: string;
    tasks: TemplateTaskItem[];
  };
  HABIT_CHECKIN_CARD: {
    heading?: string;
    habits: TemplateHabitItem[];
    date?: string;
  };
  GOAL_PROGRESS_REPORT: {
    heading?: string;
    goals: TemplateGoalItem[];
  };
  FINANCE_LEDGER_SUMMARY: {
    heading?: string;
    spentTodayRupees?: number;
    spentMonthRupees?: number;
    loanRemainingRupees?: number | null;
    pendingProposalsCount?: number;
    note?: string;
  };
  COMMS_DIGEST_CARD: {
    heading?: string;
    emails?: TemplateEmailItem[];
    events?: TemplateCalendarEventItem[];
    draftUrl?: string;
  };
  CUSTOM_ADAPTIVE_CARD: {
    title: string;
    badge?: string;
    sections: Array<{ heading?: string; bullets: string[] }>;
    footer?: string;
    chips?: ActionChip[];
  };
}

export interface SmartTemplateRenderResult {
  templateId: SmartTemplateId;
  text: string;
  actionChips: ActionChip[];
}

function cleanText(raw: string): string {
  return stripInternalIds(raw).replace(/\s+/g, " ").trim();
}

function bold(text: string, channel: "telegram" | "web"): string {
  const safe = cleanText(text);
  return channel === "telegram"
    ? `<b>${escapeTelegramHtml(safe)}</b>`
    : `**${safe}**`;
}

function italic(text: string, channel: "telegram" | "web"): string {
  const safe = cleanText(text);
  return channel === "telegram"
    ? `<i>${escapeTelegramHtml(safe)}</i>`
    : `*${safe}*`;
}

function bullet(line: string, channel: "telegram" | "web"): string {
  const safe = cleanText(line);
  return channel === "telegram" ? `• ${escapeTelegramHtml(safe)}` : `- ${safe}`;
}

function finalizeCard(
  rawLines: string[],
  chips: ActionChip[],
  templateId: SmartTemplateId,
  channel: "telegram" | "web",
): SmartTemplateRenderResult {
  const cleaned = stripInternalIds(rawLines.join("\n"));
  const formatted = formatOutboundMessage(
    cleaned,
    channel === "telegram" ? "telegram" : "web",
  );
  const maxChips = channel === "telegram" ? 6 : 10;
  return {
    templateId,
    text: formatted,
    actionChips: mergeActionChips([chips], maxChips),
  };
}

/**
 * Renders a structured, mobile-first operator card for Telegram HTML or Web Markdown
 * together with matching interactive ActionChips. Zero internal DB IDs appear in prose.
 */
export function renderSmartTemplate<K extends SmartTemplateId>(
  templateId: K,
  data: SmartTemplatePayloadMap[K],
  channel: "telegram" | "web" = "telegram",
): SmartTemplateRenderResult {
  switch (templateId) {
    case "DAILY_COMMAND_BRIEFING": {
      const payload = data as SmartTemplatePayloadMap["DAILY_COMMAND_BRIEFING"];
      const salutation =
        cleanText(payload.salutation || "Divyesh") || "Divyesh";
      const header = payload.dateLabel
        ? `MORNING COMMAND — ${salutation} (${cleanText(payload.dateLabel)})`
        : `MORNING COMMAND — ${salutation}`;
      const lines: string[] = [bold(header, channel)];
      const chips: ActionChip[] = [];

      const events = payload.calendarEvents ?? [];
      if (events.length > 0) {
        lines.push("", bold("Schedule Today", channel));
        for (const ev of events.slice(0, 5)) {
          const timeRange = ev.endIst
            ? `${cleanText(ev.startIst)} – ${cleanText(ev.endIst)}`
            : cleanText(ev.startIst);
          const loc = ev.location ? ` @ ${cleanText(ev.location)}` : "";
          lines.push(
            bullet(`${timeRange} · ${cleanText(ev.title)}${loc}`, channel),
          );
        }
      }

      const openTasks = (payload.tasks ?? []).filter(
        (t) => t.status !== "done" && t.status !== "completed",
      );
      if (openTasks.length > 0) {
        lines.push("", bold(`Priority Tasks (${openTasks.length})`, channel));
        for (const task of openTasks.slice(0, 4)) {
          const tag = task.priority ? `[${cleanText(task.priority)}] ` : "";
          const due = task.dueLabel ? ` (${cleanText(task.dueLabel)})` : "";
          lines.push(bullet(`${tag}${cleanText(task.title)}${due}`, channel));
          chips.push(
            ...buildTaskActionChips(
              { id: task.id, title: task.title, status: task.status },
              openTasks.length === 1 ? "pair" : "open",
            ),
          );
        }
      }

      const pendingHabits = (payload.habits ?? []).filter(
        (h) => !h.completedToday,
      );
      if (pendingHabits.length > 0) {
        lines.push(
          "",
          bold(`Habits Remaining (${pendingHabits.length})`, channel),
        );
        for (const h of pendingHabits.slice(0, 4)) {
          const streakNote =
            typeof h.streak === "number" && h.streak > 0
              ? ` · ${h.streak}d streak`
              : "";
          lines.push(bullet(`${cleanText(h.name)}${streakNote}`, channel));
          chips.push(
            ...buildHabitActionChips(
              { name: h.name, date: h.date, completedToday: false },
              pendingHabits.length === 1 ? "pair" : "open",
            ),
          );
        }
      }

      const unread = payload.unreadEmails ?? [];
      if (unread.length > 0) {
        lines.push("", bold(`Inbox Highlights (${unread.length})`, channel));
        for (const email of unread.slice(0, 3)) {
          lines.push(
            bullet(
              `${cleanText(email.sender)}: ${cleanText(email.subject)}`,
              channel,
            ),
          );
          if (email.draftUrl) {
            chips.push(buildGmailDraftActionChip(email.draftUrl));
          }
        }
      }

      if (payload.topGoal) {
        const g = payload.topGoal;
        lines.push(
          "",
          bold("North Star Goal", channel),
          bullet(
            `${cleanText(g.title)} — ${Math.round(g.progressPct)}%`,
            channel,
          ),
        );
      }

      if (lines.length === 1) {
        lines.push(
          "",
          italic("Clear board for today. Ready when you are.", channel),
        );
      }

      if (payload.extraChips && payload.extraChips.length > 0) {
        chips.push(...payload.extraChips);
      }
      lines.push(
        "",
        italic(`— ${resolveAssistantName(payload.assistantName)}`, channel),
      );
      return finalizeCard(lines, chips, templateId, channel);
    }

    case "TASK_ACTION_BOARD": {
      const payload = data as SmartTemplatePayloadMap["TASK_ACTION_BOARD"];
      const heading = cleanText(payload.heading || "Task Action Board");
      const lines: string[] = [bold(heading, channel)];
      const chips: ActionChip[] = [];

      if (payload.tasks.length === 0) {
        lines.push(italic("No matching tasks on the board.", channel));
        return finalizeCard(lines, chips, templateId, channel);
      }

      const openTasks = payload.tasks.filter(
        (t) => t.status !== "done" && t.status !== "completed",
      );
      const doneTasks = payload.tasks.filter(
        (t) => t.status === "done" || t.status === "completed",
      );

      for (const task of openTasks.slice(0, 6)) {
        const prio = task.priority ? `[${cleanText(task.priority)}] ` : "";
        const due = task.dueLabel ? ` · ${cleanText(task.dueLabel)}` : "";
        lines.push(bullet(`${prio}${cleanText(task.title)}${due}`, channel));
        chips.push(
          ...buildTaskActionChips(
            { id: task.id, title: task.title, status: task.status },
            openTasks.length === 1 ? "pair" : "open",
          ),
        );
      }

      if (doneTasks.length > 0) {
        lines.push("", bold("Completed", channel));
        for (const task of doneTasks.slice(0, 3)) {
          lines.push(bullet(`✓ ${cleanText(task.title)}`, channel));
          chips.push(
            ...buildTaskActionChips(
              { id: task.id, title: task.title, status: "done" },
              "completed",
            ),
          );
        }
      }

      return finalizeCard(lines, chips, templateId, channel);
    }

    case "HABIT_CHECKIN_CARD": {
      const payload = data as SmartTemplatePayloadMap["HABIT_CHECKIN_CARD"];
      const heading = cleanText(payload.heading || "Habit Check-In");
      const lines: string[] = [bold(heading, channel)];
      const chips: ActionChip[] = [];

      if (payload.habits.length === 0) {
        lines.push(italic("No habits scheduled right now.", channel));
        return finalizeCard(lines, chips, templateId, channel);
      }

      for (const habit of payload.habits.slice(0, 5)) {
        const stateTag = habit.completedToday ? "✓ Logged" : "Pending";
        const streak =
          typeof habit.streak === "number" ? ` (${habit.streak}d streak)` : "";
        lines.push(
          bullet(`${cleanText(habit.name)} — ${stateTag}${streak}`, channel),
        );
        chips.push(
          ...buildHabitActionChips(
            {
              name: habit.name,
              date: habit.date ?? payload.date,
              completedToday: habit.completedToday,
            },
            habit.completedToday ? "logged" : "pair",
          ),
        );
      }

      return finalizeCard(lines, chips, templateId, channel);
    }

    case "GOAL_PROGRESS_REPORT": {
      const payload = data as SmartTemplatePayloadMap["GOAL_PROGRESS_REPORT"];
      const heading = cleanText(payload.heading || "Goal Progress");
      const lines: string[] = [bold(heading, channel)];

      if (payload.goals.length === 0) {
        lines.push(italic("No active goals tracked yet.", channel));
      } else {
        for (const g of payload.goals.slice(0, 6)) {
          const pct = Math.round(Math.max(0, Math.min(100, g.progressPct)));
          const meta = [g.horizon, g.status].filter(Boolean).join(" · ");
          const range =
            g.currentLabel && g.targetLabel
              ? ` (${cleanText(g.currentLabel)} / ${cleanText(g.targetLabel)})`
              : "";
          lines.push(
            bullet(
              `${cleanText(g.title)} — ${pct}%${range}${meta ? ` [${cleanText(meta)}]` : ""}`,
              channel,
            ),
          );
        }
      }

      return finalizeCard(lines, [], templateId, channel);
    }

    case "FINANCE_LEDGER_SUMMARY": {
      const payload = data as SmartTemplatePayloadMap["FINANCE_LEDGER_SUMMARY"];
      const heading = cleanText(payload.heading || "Finance Ledger Summary");
      const lines: string[] = [bold(heading, channel)];

      if (typeof payload.spentTodayRupees === "number") {
        lines.push(
          bullet(
            `Spent today (IST): ${formatINR(payload.spentTodayRupees)}`,
            channel,
          ),
        );
      }
      if (typeof payload.spentMonthRupees === "number") {
        lines.push(
          bullet(
            `Month-to-date: ${formatINR(payload.spentMonthRupees)}`,
            channel,
          ),
        );
      }
      if (typeof payload.loanRemainingRupees === "number") {
        lines.push(
          bullet(
            `Loan remaining: ${formatINR(payload.loanRemainingRupees)}`,
            channel,
          ),
        );
      }
      if (
        typeof payload.pendingProposalsCount === "number" &&
        payload.pendingProposalsCount > 0
      ) {
        lines.push(
          bullet(
            `Awaiting approval: ${payload.pendingProposalsCount} pending proposal${payload.pendingProposalsCount === 1 ? "" : "s"}`,
            channel,
          ),
        );
      }
      if (payload.note) {
        lines.push("", italic(payload.note, channel));
      }

      return finalizeCard(lines, [], templateId, channel);
    }

    case "COMMS_DIGEST_CARD": {
      const payload = data as SmartTemplatePayloadMap["COMMS_DIGEST_CARD"];
      const heading = cleanText(payload.heading || "Workspace & Inbox Digest");
      const lines: string[] = [bold(heading, channel)];
      const chips: ActionChip[] = [];

      const events = payload.events ?? [];
      if (events.length > 0) {
        lines.push("", bold("Calendar", channel));
        for (const ev of events.slice(0, 5)) {
          const end = ev.endIst ? ` – ${cleanText(ev.endIst)}` : "";
          lines.push(
            bullet(
              `${cleanText(ev.startIst)}${end}: ${cleanText(ev.title)}`,
              channel,
            ),
          );
        }
      }

      const emails = payload.emails ?? [];
      if (emails.length > 0) {
        lines.push("", bold("Gmail Threads", channel));
        for (const em of emails.slice(0, 5)) {
          const snip = em.snippet ? ` — ${cleanText(em.snippet)}` : "";
          lines.push(
            bullet(
              `${cleanText(em.sender)} · ${cleanText(em.subject)}${snip}`,
              channel,
            ),
          );
          if (em.draftUrl) {
            chips.push(buildGmailDraftActionChip(em.draftUrl));
          }
        }
      }

      if (payload.draftUrl) {
        chips.push(buildGmailDraftActionChip(payload.draftUrl));
      }

      if (events.length === 0 && emails.length === 0) {
        lines.push(
          italic("No recent events or matching email threads.", channel),
        );
      }

      return finalizeCard(lines, chips, templateId, channel);
    }

    case "CUSTOM_ADAPTIVE_CARD": {
      const payload = data as SmartTemplatePayloadMap["CUSTOM_ADAPTIVE_CARD"];
      const header = payload.badge
        ? `${cleanText(payload.title)} [${cleanText(payload.badge)}]`
        : cleanText(payload.title);
      const lines: string[] = [bold(header, channel)];

      for (const section of payload.sections) {
        if (section.bullets.length === 0) continue;
        lines.push("");
        if (section.heading) {
          lines.push(bold(section.heading, channel));
        }
        for (const b of section.bullets.slice(0, 8)) {
          lines.push(bullet(b, channel));
        }
      }

      if (payload.footer) {
        lines.push("", italic(payload.footer, channel));
      }

      return finalizeCard(lines, payload.chips ?? [], templateId, channel);
    }
  }
}
