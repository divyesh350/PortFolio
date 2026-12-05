/**
 * @file tool-result-digest.ts
 * @description Deterministic fallbacks when specialist agents run read tools but return empty prose.
 */

import type { ExecutedToolRecord } from "../tool-orchestrator";
import { stripInternalIds } from "../formatters/outbound-formatter";

export const MAX_TOOL_DIGEST_CHARS = 4500;

const READ_TOOL_NAMES = new Set([
  "webSearch",
  "scrapeUrl",
  "listCalendarEvents",
  "listTasks",
  "listReminders",
  "searchEmails",
  "readEmailThread",
]);

function calendarLabelFromArgs(args: Record<string, unknown>): string {
  const id = typeof args.calendarId === "string" ? args.calendarId.trim() : "";
  if (!id || id === "primary") return "Primary";
  if (/jarvis/i.test(id)) return "JARVIS OS";
  return "Calendar";
}

function asRecord(value: unknown): Record<string, unknown> | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  return value as Record<string, unknown>;
}

function capText(text: string, max = 1200): string {
  const clean = stripInternalIds(text).trim();
  if (clean.length <= max) return clean;
  return `${clean.slice(0, Math.max(0, max - 3))}...`;
}

function digestWebOrScrape(toolName: string, result: unknown): string[] {
  const rec = asRecord(result);
  if (!rec) return [];
  if (rec.ok === false || rec.error) {
    const err =
      typeof rec.error === "string" ? rec.error : `${toolName} failed.`;
    return [`**${toolName}:** ${err}`];
  }
  const content = typeof rec.content === "string" ? rec.content.trim() : "";
  if (!content) return [`**${toolName}:** No content returned.`];
  return [`**${toolName}:**`, capText(content, 2000)];
}

function digestCalendarEvents(
  args: Record<string, unknown>,
  result: unknown,
): string[] {
  const rec = asRecord(result);
  const label = calendarLabelFromArgs(args);
  if (!rec) return [];
  if (rec.error) {
    return [`**${label} calendar:** ${String(rec.error)}`];
  }
  const events = Array.isArray(rec.events) ? rec.events : [];
  if (events.length === 0) {
    return [`**${label} calendar:** No events in this window.`];
  }
  const lines = events.slice(0, 20).map((raw) => {
    const ev = asRecord(raw);
    if (!ev) return null;
    const summary =
      typeof ev.summary === "string" ? ev.summary.trim() : "Untitled";
    const start = typeof ev.startIst === "string" ? ev.startIst : "";
    const end = typeof ev.endIst === "string" ? ev.endIst : "";
    const loc =
      typeof ev.location === "string" && ev.location.trim()
        ? ` · ${ev.location.trim()}`
        : "";
    const time = start && end && start !== end ? `${start} – ${end}` : start;
    return `- ${time} · ${summary}${loc} · ${label}`;
  });
  return [
    `**${label} calendar (${events.length} event${events.length === 1 ? "" : "s"}):**`,
    ...lines.filter((l): l is string => Boolean(l)),
  ];
}

function digestTasks(result: unknown): string[] {
  const rec = asRecord(result);
  if (!rec) return [];
  const tasks = Array.isArray(rec.tasks) ? rec.tasks : [];
  if (tasks.length === 0) return ["**Tasks:** None matched."];
  const lines = tasks.slice(0, 15).map((raw) => {
    const t = asRecord(raw);
    if (!t) return null;
    const title = typeof t.title === "string" ? t.title : "Task";
    const status = typeof t.status === "string" ? t.status : "";
    const due =
      typeof t.dueDate === "string" && t.dueDate ? ` · due ${t.dueDate}` : "";
    return `- [${status || "open"}] ${title}${due}`;
  });
  return ["**Tasks:**", ...lines.filter((l): l is string => Boolean(l))];
}

function digestReminders(result: unknown): string[] {
  const rec = asRecord(result);
  if (!rec) return [];
  const reminders = Array.isArray(rec.reminders) ? rec.reminders : [];
  if (reminders.length === 0) return ["**Reminders:** None upcoming."];
  const lines = reminders.slice(0, 15).map((raw) => {
    const r = asRecord(raw);
    if (!r) return null;
    const msg =
      typeof r.message === "string"
        ? r.message
        : typeof r.title === "string"
          ? r.title
          : "Reminder";
    const due = typeof r.dueAt === "string" ? r.dueAt : "";
    return `- ${msg}${due ? ` · ${due}` : ""}`;
  });
  return ["**Reminders:**", ...lines.filter((l): l is string => Boolean(l))];
}

function digestEmails(result: unknown): string[] {
  const rec = asRecord(result);
  if (!rec) return [];
  if (rec.error) return [`**Gmail:** ${String(rec.error)}`];
  const emails = Array.isArray(rec.emails) ? rec.emails : [];
  if (emails.length === 0) return ["**Gmail:** No threads matched."];
  const lines = emails.slice(0, 10).map((raw) => {
    const e = asRecord(raw);
    if (!e) return null;
    const subject = typeof e.subject === "string" ? e.subject : "(no subject)";
    const from = typeof e.from === "string" ? e.from : "";
    const date = typeof e.dateLabel === "string" ? e.dateLabel : "";
    const snippet =
      typeof e.snippet === "string" ? capText(e.snippet, 120) : "";
    return `- ${date} · ${from} · **${subject}**${snippet ? ` — ${snippet}` : ""}`;
  });
  return ["**Gmail:**", ...lines.filter((l): l is string => Boolean(l))];
}

/**
 * Builds a user-visible digest from executed read tools (capped).
 */
export function buildReadToolDigest(
  executedTools: ExecutedToolRecord[],
  opts?: { channel?: "web" | "voice" | "telegram" },
): string {
  void opts;
  const readTools = executedTools.filter((t) => READ_TOOL_NAMES.has(t.name));
  if (readTools.length === 0) return "";

  const blocks: string[] = [];
  for (const tool of readTools) {
    const args = tool.args ?? {};
    switch (tool.name) {
      case "webSearch":
      case "scrapeUrl":
        blocks.push(...digestWebOrScrape(tool.name, tool.result));
        break;
      case "listCalendarEvents":
        blocks.push(...digestCalendarEvents(args, tool.result));
        break;
      case "listTasks":
        blocks.push(...digestTasks(tool.result));
        break;
      case "listReminders":
        blocks.push(...digestReminders(tool.result));
        break;
      case "searchEmails":
        blocks.push(...digestEmails(tool.result));
        break;
      default:
        break;
    }
  }

  const combined = blocks.join("\n").trim();
  if (!combined) return "";
  return combined.length > MAX_TOOL_DIGEST_CHARS
    ? `${combined.slice(0, MAX_TOOL_DIGEST_CHARS - 24)}\n\n[Truncated digest]`
    : combined;
}

/**
 * Short excerpt for rolling-summary refresh (names, events, URLs).
 */
export function buildReadToolSummaryExcerpt(
  executedTools: ExecutedToolRecord[],
): string {
  const digest = buildReadToolDigest(executedTools);
  if (!digest) return "";
  return digest.length > 900 ? `${digest.slice(0, 897)}...` : digest;
}

export function isBareCompletedReply(reply: string): boolean {
  const t = reply.trim();
  return (
    !t ||
    /^completed\.?$/i.test(t) ||
    /^completed requested actions\.?$/i.test(t)
  );
}
