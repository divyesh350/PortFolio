/**
 * @file outbound-formatter.ts
 * @description Universal outbound message formatter and zero-ID sanitization guard
 *              shared across Center chat, Telegram HTML, Voice TTS, and Notifications.
 *
 * @responsibilities
 * - Deterministically strip internal database identifiers (CUIDs, UUIDv4s, prefixed IDs,
 *   parenthetical/bracketed ID tags) while preserving URLs, ISO dates, ₹ amounts, and fenced code.
 * - Convert Markdown safely to Telegram HTML (`parse_mode: "HTML"`) with HTML-escaped interpolations,
 *   snake_case preservation, table-to-bullet conversion, and clean plain-text fallback.
 * - Format outbound text for web, voice, and notification channels.
 *
 * @dependencies
 * - None (pure TypeScript utilities)
 *
 * @usedBy
 * - src/server/jarvis/formatters/telegram-templates.ts
 * - src/server/jarvis/chat-service.ts
 * - src/server/jarvis/telegram-service.ts
 * - src/server/jarvis/voice-service.ts
 * - src/server/jarvis/notification-repository.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

export type OutboundChannel = "telegram" | "web" | "voice" | "notification";

const MASK_PREFIX = "\u0000JARVIS_MASK_";
const MASK_SUFFIX = "\u0000";

function createMaskStore() {
  const values: string[] = [];
  const mask = (raw: string): string => {
    const idx = values.length;
    values.push(raw);
    return `${MASK_PREFIX}${idx}${MASK_SUFFIX}`;
  };
  const restore = (text: string): string => {
    let out = text;
    // Restore iteratively in case a masked span wrapped another mask.
    for (let pass = 0; pass < 3; pass++) {
      const next = out.replace(
        /\u0000JARVIS_MASK_(\d+)\u0000/g,
        (_m, idxStr: string) => values[Number(idxStr)] ?? "",
      );
      if (next === out) break;
      out = next;
    }
    return out;
  };
  return { mask, restore };
}

// URL matcher that keeps balanced parentheses inside URLs while stopping before markdown `)`
const URL_RE =
  /https?:\/\/(?:[^\s<>"'`\]()]+|\([^\s<>"'`\]()]*\))+(?<![.,;:!?])/gi;
const ISO_DATE_RE =
  /\b\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2}))?\b/g;
const RUPEE_AMOUNT_RE = /₹\s*[\d,]+(?:\.\d+)?/g;
const FENCED_CODE_RE = /```[\s\S]*?```/g;

// Internal ID scrub patterns (applied outside protected spans)
const PAREN_ID_TAG_RE =
  /\(\s*(?:(?:task|goal|proj(?:ect)?|prop(?:osal)?|mem(?:ory)?|rem(?:inder)?|win(?:dow)?|job|area|ref(?:erence)?)[\s_-]*)?id\s*:\s*[^)\n]+\)/gi;
const BRACKET_ID_TAG_RE =
  /\[\s*(?:(?:task|goal|proj(?:ect)?|prop(?:osal)?|mem(?:ory)?|rem(?:inder)?|win(?:dow)?|job|area|ref(?:erence)?)[\s_-]*)?id\s*:\s*[^\]\n]+\]/gi;
const BRACKET_HASH_ID_RE = /\[#(?:c[a-z0-9]{4,}(?:\.\.\.)?|\d{2,})\]/gi;
const INLINE_LABEL_ID_RE =
  /\b(?:(?:task|goal|proj(?:ect)?|prop(?:osal)?|mem(?:ory)?|rem(?:inder)?|win(?:dow)?|job|area)[\s_-]*)?id\s*:\s*`?(?:c[a-z0-9]{4,}(?:\.\.\.)?|(?:task|goal|proj|prop|mem|rem|win|job)_[a-z0-9]{4,}(?:\.\.\.)?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[a-z0-9]{4,}(?:[_-][a-z0-9]+)+)`?/gi;
const BACKTICK_ID_RE =
  /`(?:c[a-z0-9]{24}|c(?:lx|mi|m[0-9]|n[0-9])[a-z0-9]{2,}(?:\.\.\.)?|(?:task|goal|proj|prop|mem|rem|win|job)_[a-z0-9]{6,}(?:\.\.\.)?|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})`/gi;
const HASH_CUID_OR_PREFIX_RE =
  /#(?:c[a-z0-9]{24}|c(?:lx|mi|m[0-9]|n[0-9])[a-z0-9]{2,}(?:\.\.\.)?|(?:task|goal|proj|prop|mem|rem|win|job)_[a-z0-9]{6,}(?:\.\.\.)?)/gi;
const BARE_CUID_RE = /\b[c][a-z0-9]{24}\b/gi;
const PREFIXED_ID_RE =
  /\b(task|goal|proj|prop|mem|rem|win|job)_[a-z0-9]{10,}\b/gi;
const UUID_V4_RE =
  /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;

const SCRUB_PATTERNS: RegExp[] = [
  PAREN_ID_TAG_RE,
  BRACKET_ID_TAG_RE,
  BRACKET_HASH_ID_RE,
  INLINE_LABEL_ID_RE,
  BACKTICK_ID_RE,
  HASH_CUID_OR_PREFIX_RE,
  BARE_CUID_RE,
  PREFIXED_ID_RE,
  UUID_V4_RE,
];

/**
 * Scrubs internal database IDs (CUIDs, UUIDs, prefixed IDs, and ID tags) from
 * user-facing text while leaving URLs, ISO dates, ₹ amounts, and fenced code untouched.
 */
export function stripInternalIds(text: string): string {
  if (!text) return "";

  const store = createMaskStore();
  let masked = text.replace(/\r\n/g, "\n");

  // Mask protected spans in priority order before running ID regexes.
  masked = masked.replace(FENCED_CODE_RE, (m) => store.mask(m));
  masked = masked.replace(URL_RE, (m) => store.mask(m));
  masked = masked.replace(RUPEE_AMOUNT_RE, (m) => store.mask(m));
  masked = masked.replace(ISO_DATE_RE, (m) => store.mask(m));

  const cleanedLines = masked.split("\n").map((line) => {
    let scrubbed = line;
    let removedOnLine = false;

    for (const pattern of SCRUB_PATTERNS) {
      pattern.lastIndex = 0;
      const next = scrubbed.replace(pattern, () => {
        removedOnLine = true;
        return "";
      });
      scrubbed = next;
    }

    // Collapse trailing colon before empty parens and empty parens unconditionally.
    scrubbed = scrubbed.replace(/:[ \t]*\(\s*[,;:—–-]*\s*\)/g, () => {
      removedOnLine = true;
      return "";
    });
    scrubbed = scrubbed.replace(/[ \t]*\(\s*[,;:—–-]*\s*\)/g, () => {
      removedOnLine = true;
      return "";
    });

    if (removedOnLine) {
      scrubbed = scrubbed.replace(/[ \t]*\[\s*[,;:—–-]*\s*\]/g, "");
      scrubbed = scrubbed.replace(/[ \t]*[—–][ \t]+[—–][ \t]*/g, " — ");
      scrubbed = scrubbed.replace(/^[ \t]*(?:[—–:,;|]|-(?!\s))/g, "");
      scrubbed = scrubbed.replace(
        /^([ \t]*(?:[-*•]|[0-9]+\.)[ \t]+)[—–:,-]+[ \t]+/,
        "$1",
      );
      scrubbed = scrubbed.replace(/[ \t]+([,:;.!?])(?=\s|$)/g, "$1");
      scrubbed = scrubbed.replace(/[ \t]*[:—–-][ \t]*$/g, "");
    }

    scrubbed = scrubbed.replace(/(\S)[ \t]{2,}/g, "$1 ");
    scrubbed = scrubbed.replace(/[ \t]+$/g, "");
    return scrubbed;
  });

  const restored = store.restore(cleanedLines.join("\n"));
  return restored.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Escapes HTML special characters for Telegram HTML `parse_mode: "HTML"`.
 */
export function escapeTelegramHtml(value: string): string {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

function escapeTelegramHtmlAttr(value: string): string {
  return escapeTelegramHtml(value).replace(/"/g, "&quot;");
}

function unescapeTelegramEntities(value: string): string {
  return value
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&#x27;/g, "'")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&amp;/g, "&");
}

const VALID_TELEGRAM_TAG_RE =
  /<\/?(?:b|strong|i|em|u|s|del|code|pre)>|<a\s+href="(?:https?:\/\/|tg:\/\/)[^"\s<>]+">|<\/a>/gi;
const TELEGRAM_HTML_ENTITY_RE = /&(?:amp|lt|gt|quot|#39|#x27);/g;

function parseMarkdownTableRow(line: string): string[] {
  const trimmed = line.trim().replace(/^\|/, "").replace(/\|$/, "");
  return trimmed.split("|").map((cell) => cell.trim());
}

function isMarkdownTableSeparator(line: string): boolean {
  const trimmed = line.trim();
  if (!trimmed.includes("|") && !trimmed.includes("-")) return false;
  return /^\|?\s*:?-{2,}:?\s*(?:\|\s*:?-{2,}:?\s*)+\|?$/.test(trimmed);
}

function convertMarkdownTablesToBullets(lines: string[]): string[] {
  const output: string[] = [];
  let i = 0;

  while (i < lines.length) {
    const line = lines[i]!;
    const next = lines[i + 1];

    if (
      line.trim().includes("|") &&
      next !== undefined &&
      isMarkdownTableSeparator(next)
    ) {
      const headers = parseMarkdownTableRow(line);
      i += 2;

      while (i < lines.length) {
        const rowLine = lines[i]!;
        if (!rowLine.trim().includes("|") || !rowLine.trim()) {
          break;
        }
        const cells = parseMarkdownTableRow(rowLine);
        if (cells.every((c) => !c)) {
          i++;
          continue;
        }

        if (cells.length === 2) {
          const left = cells[0];
          const right = cells[1];
          if (left && right) {
            output.push(`• <b>${left}:</b> ${right}`);
          } else {
            output.push(`• ${left || right}`);
          }
        } else {
          const lead = cells[0] ? `<b>${cells[0]}</b>` : "";
          const details: string[] = [];
          for (let col = 1; col < cells.length; col++) {
            const val = cells[col];
            if (!val) continue;
            const header = headers[col];
            details.push(header ? `${header}: ${val}` : val);
          }
          const combined = [lead, details.join(" · ")]
            .filter(Boolean)
            .join(" — ");
          if (combined) {
            output.push(`• ${combined}`);
          }
        }
        i++;
      }
      continue;
    }

    output.push(line);
    i++;
  }

  return output;
}

/**
 * Converts clean Markdown (or pre-formatted Telegram HTML templates) into
 * safe, escaped Telegram HTML (`<b>`, `<i>`, `<code>`, `<pre>`, `<a href>`, `•` bullets).
 */
export function formatMarkdownToTelegramHtml(text: string): string {
  const clean = stripInternalIds(text);
  if (!clean) return "";

  const store = createMaskStore();
  let working = clean;

  // Preserve valid pre-built Telegram HTML tags so template cards stay intact.
  let hasPrebuiltTelegramHtml = false;
  working = working.replace(VALID_TELEGRAM_TAG_RE, (m) => {
    hasPrebuiltTelegramHtml = true;
    return store.mask(m);
  });

  if (hasPrebuiltTelegramHtml) {
    working = working.replace(TELEGRAM_HTML_ENTITY_RE, (m) => store.mask(m));
  }

  // Convert fenced code blocks before inline formatting and HTML escaping.
  working = working.replace(
    /```(?:[^\n]*\n)?([\s\S]*?)```/g,
    (_m, code: string) => {
      const trimmedCode = code.replace(/^\n+|\n+$/g, "");
      return store.mask(`<pre>${escapeTelegramHtml(trimmedCode)}</pre>`);
    },
  );

  // Convert inline code before bold/italic so snake_case like `next_js` stays literal.
  working = working.replace(/`([^`\n]+)`/g, (_m, code: string) =>
    store.mask(`<code>${escapeTelegramHtml(code)}</code>`),
  );

  // Convert Markdown links before escaping or underscore italics.
  working = working.replace(
    /\[([^\]]+)\]\(((?:https?:\/\/|tg:\/\/)[^\s)]+)\)/g,
    (_m, label: string, url: string) =>
      store.mask(
        `<a href="${escapeTelegramHtmlAttr(url)}">${escapeTelegramHtml(label)}</a>`,
      ),
  );

  // Escape remaining raw HTML characters outside masked tags/code/links.
  working = escapeTelegramHtml(working);

  // Convert block structures (tables, rules, headings, quotes, bullets).
  const tableNormalized = convertMarkdownTablesToBullets(working.split("\n"));
  const blockLines = tableNormalized.map((line) => {
    if (/^\s*(?:---+|___+|\*\*\*+)\s*$/.test(line)) {
      return "";
    }
    const headingMatch = line.match(/^\s*#{1,6}\s+(.+?)\s*$/);
    if (headingMatch) {
      const inner = headingMatch[1]!.replace(/\*\*(.+?)\*\*/g, "$1").trim();
      return `<b>${inner}</b>`;
    }
    const quoteMatch = line.match(/^\s*&gt;\s?(.*)$/);
    if (quoteMatch) {
      return quoteMatch[1] ?? "";
    }
    const bulletMatch = line.match(/^[ \t]*[-*+]\s+(?:\[[ xX]\]\s+)?(.+)$/);
    if (bulletMatch) {
      return `• ${bulletMatch[1]}`;
    }
    return line;
  });

  working = blockLines.join("\n");

  // Inline bold (**text** and boundary __text__)
  working = working.replace(/\*\*([^\n*]+?(?:\*[^\n*]+?)*?)\*\*/g, "<b>$1</b>");
  working = working.replace(
    /(^|[\s(>])__(?!\s)([^\n]+?)(?<!\s)__(?=$|[\s).,!?:;<])/g,
    "$1<b>$2</b>",
  );

  // Inline italics (*text* and boundary-only _text_, preserving next_js / log_habit)
  working = working.replace(
    /(^|[\s(>])\*([^\s*\n][^*\n]*?[^\s*\n]|[^\s*\n])\*(?=$|[\s).,!?:;<])/g,
    "$1<i>$2</i>",
  );
  working = working.replace(
    /(^|[\s(>])_([^\s_\n][^_\n]*?[^\s_\n]|[^\s_\n])_(?=$|[\s).,!?:;<])/g,
    "$1<i>$2</i>",
  );

  // Guard against any stray unmatched **
  working = working.replace(/\*\*/g, "");

  return store
    .restore(working)
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

/**
 * Converts Telegram HTML back to clean plain text with links expanded, entities
 * unescaped, and zero raw `**` or HTML tags (used as parse-failure fallback).
 */
export function stripTelegramHtmlToPlainText(html: string): string {
  if (!html) return "";

  let plain = html.replace(
    /<a\s+href="([^"]+)">([\s\S]*?)<\/a>/gi,
    (_m, href: string, label: string) => {
      const cleanHref = unescapeTelegramEntities(href).trim();
      const cleanLabel = unescapeTelegramEntities(
        label.replace(/<[^>]+>/g, ""),
      ).trim();
      if (!cleanLabel || cleanLabel === cleanHref) {
        return cleanHref;
      }
      return `${cleanLabel} (${cleanHref})`;
    },
  );

  plain = plain.replace(
    /<\/?(?:b|strong|i|em|u|s|del|code|pre|a)(?:\s+[^>]*)?>/gi,
    "",
  );
  plain = unescapeTelegramEntities(plain);
  plain = plain.replace(/\*\*/g, "");
  plain = plain.replace(/^\s*#{1,6}\s+/gm, "");

  return plain.replace(/\n{3,}/g, "\n\n").trim();
}

/**
 * Strips Markdown and Telegram HTML markup into clean plain text suitable for
 * speech synthesis or plain-text notifications.
 */
export function stripMarkupToPlainText(
  text: string,
  options?: { preserveNewlines?: boolean; codePlaceholder?: string },
): string {
  const scrubbed = stripInternalIds(text);
  if (!scrubbed) return "";

  let plain = scrubbed;
  if (options?.codePlaceholder !== undefined) {
    plain = plain.replace(/```[\s\S]*?```/g, options.codePlaceholder);
  } else {
    plain = plain.replace(/```(?:[^\n]*\n)?([\s\S]*?)```/g, "$1");
  }

  // Expand HTML links and strip allowed HTML tags
  plain = plain.replace(
    /<a\s+href="[^"]+">([\s\S]*?)<\/a>/gi,
    (_m, label: string) => label,
  );
  plain = plain.replace(
    /<\/?(?:b|strong|i|em|u|s|del|code|pre|a)(?:\s+[^>]*)?>/gi,
    "",
  );
  plain = unescapeTelegramEntities(plain);

  // Strip markdown links, inline code, headings, emphasis, and quotes
  plain = plain.replace(/\[([^\]]+)\]\([^)]+\)/g, "$1");
  plain = plain.replace(/`([^`]+)`/g, "$1");
  plain = plain.replace(/^\s*#{1,6}\s+/gm, "");
  plain = plain.replace(/^\s*(?:---+|___+|\*\*\*+)\s*$/gm, "");
  plain = plain.replace(/^\s*[-*+]\s+(?:\[[ xX]\]\s+)?/gm, "");
  plain = plain.replace(/[*#_~>]/g, "");
  plain = plain.replace(
    /(^|[\s(>])_([^\s_\n][^_\n]*?[^\s_\n]|[^\s_\n])_(?=$|[\s).,!?:;<])/g,
    "$1$2",
  );

  if (options?.preserveNewlines) {
    return plain
      .split("\n")
      .map((l) => l.replace(/[ \t]{2,}/g, " ").trim())
      .filter(Boolean)
      .join("\n")
      .trim();
  }

  return plain.replace(/\s+/g, " ").trim();
}

export function truncateNotificationTitle(
  title: string,
  maxChars = 60,
): string {
  const clean = stripMarkupToPlainText(title, { preserveNewlines: false });
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 3)).trimEnd()}...`;
}

/**
 * Formats separate notification title and body fields cleanly before DB persistence.
 * Enforces zero IDs, <= 60 char plain-text title, and 1–2 concise plain lines for body.
 */
export function formatNotificationFields(
  title: string,
  body: string,
): { title: string; body: string } {
  const cleanTitle = truncateNotificationTitle(title, 60);
  const plainBody = stripMarkupToPlainText(body, { preserveNewlines: true });
  const lines = plainBody
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2);

  return {
    title: cleanTitle,
    body: lines.join("\n"),
  };
}

/**
 * Formats an outbound message for the specified delivery channel after scrubbing
 * internal database identifiers.
 */
export function formatOutboundMessage(
  text: string,
  channel: OutboundChannel,
): string {
  if (!text) return "";

  switch (channel) {
    case "telegram":
      return formatMarkdownToTelegramHtml(text);

    case "web": {
      return stripInternalIds(text);
    }

    case "voice": {
      return stripMarkupToPlainText(text, {
        preserveNewlines: false,
        codePlaceholder: "Code block omitted.",
      });
    }

    case "notification": {
      const plain = stripMarkupToPlainText(text, { preserveNewlines: true });
      const lines = plain
        .split("\n")
        .map((l) => l.trim())
        .filter(Boolean);
      if (lines.length === 0) return "";
      const head = truncateNotificationTitle(lines[0]!, 60);
      const summary = lines.slice(1, 3).join("\n");
      return summary ? `${head}\n${summary}` : head;
    }
  }
}

// ---------------------------------------------------------------------------
// v8 ActionChip Contract & Sanitized Builders (Zero Internal DB IDs in Labels)
// ---------------------------------------------------------------------------

export interface TaskActionChip {
  id: string;
  kind: "task_complete" | "task_not_done";
  label: string;
  taskId: string;
  taskTitle: string;
  completed: boolean;
}

export interface HabitActionChip {
  id: string;
  kind: "habit_mark" | "habit_unmark";
  label: string;
  habitName: string;
  date: string;
  completed: boolean;
}

export interface ProposalActionChip {
  id: string;
  kind: "proposal_approve" | "proposal_reject";
  label: string;
  proposalId: string;
}

export interface GmailDraftActionChip {
  id: string;
  kind: "gmail_open_draft";
  label: string;
  draftUrl: string;
}

export interface RetryTurnActionChip {
  id: string;
  kind: "retry_turn";
  label: string;
  retryPrompt: string;
}

export interface BrowserOpenExternalActionChip {
  id: string;
  kind: "browser_open_external";
  label: string;
  url: string;
  siteLabel?: string;
}

export interface BrowserStartDockerActionChip {
  id: string;
  kind: "browser_start_docker";
  label: string;
  url: string;
  objective?: string;
  mode?: string;
}

export interface OpenRouteActionChip {
  id: string;
  kind: "open_route";
  label: string;
  route: string;
}

export type ActionChip =
  | TaskActionChip
  | HabitActionChip
  | ProposalActionChip
  | GmailDraftActionChip
  | RetryTurnActionChip
  | BrowserOpenExternalActionChip
  | BrowserStartDockerActionChip
  | OpenRouteActionChip;

/**
 * Returns today's calendar date in `Asia/Kolkata` formatted as `YYYY-MM-DD`.
 */
export function getTodayIstDateKey(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: "Asia/Kolkata",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "2026";
  const month = parts.find((p) => p.type === "month")?.value ?? "01";
  const day = parts.find((p) => p.type === "day")?.value ?? "01";
  return `${year}-${month}-${day}`;
}

/**
 * Sanitizes an ActionChip display label: strips any internal IDs, normalizes whitespace,
 * and caps length cleanly for Web pills and Telegram inline keyboard buttons.
 */
export function sanitizeActionChipLabel(rawLabel: string, maxLen = 40): string {
  const cleaned = stripInternalIds(rawLabel).replace(/\s+/g, " ").trim();
  if (!cleaned) return "Action";
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

function buildShortEntityTag(rawTitle: string, maxLen = 22): string {
  const cleaned = stripInternalIds(rawTitle).replace(/\s+/g, " ").trim();
  if (!cleaned) return "item";
  if (cleaned.length <= maxLen) return cleaned;
  return `${cleaned.slice(0, Math.max(1, maxLen - 1)).trimEnd()}…`;
}

/**
 * Builds interactive Task completion / undo chips (`task_complete`, `task_not_done`)
 * with human-only labels and zero internal IDs exposed in button copy.
 */
export function buildTaskActionChips(
  task: { id: string; title: string; status?: string },
  mode: "open" | "completed" | "pair" = "pair",
): TaskActionChip[] {
  const id = task.id.trim();
  const title = stripInternalIds(task.title).trim();
  if (!id || !title) return [];

  const shortTitle = buildShortEntityTag(title, 22);
  const chips: TaskActionChip[] = [];

  if (mode === "open" || mode === "pair") {
    chips.push({
      id: `task_complete:${id}`,
      kind: "task_complete",
      label: sanitizeActionChipLabel(`✓ Done · ${shortTitle}`),
      taskId: id,
      taskTitle: title,
      completed: true,
    });
  }
  if (mode === "completed" || mode === "pair") {
    chips.push({
      id: `task_not_done:${id}`,
      kind: "task_not_done",
      label: sanitizeActionChipLabel(
        mode === "completed"
          ? `↩ Undo · ${shortTitle}`
          : `Not yet · ${shortTitle}`,
      ),
      taskId: id,
      taskTitle: title,
      completed: false,
    });
  }
  return chips;
}

/**
 * Builds interactive Habit check-in / undo chips (`habit_mark`, `habit_unmark`).
 */
export function buildHabitActionChips(
  habit: { name: string; date?: string; completedToday?: boolean },
  mode: "open" | "logged" | "pair" = "pair",
): HabitActionChip[] {
  const name = stripInternalIds(habit.name).trim();
  if (!name) return [];
  const date = habit.date?.trim() || getTodayIstDateKey();
  const shortName = buildShortEntityTag(name, 20);
  const slugKey = name.toLowerCase().replace(/[^a-z0-9]+/g, "_");
  const chips: HabitActionChip[] = [];

  if (mode === "open" || mode === "pair") {
    chips.push({
      id: `habit_mark:${slugKey}:${date}`,
      kind: "habit_mark",
      label: sanitizeActionChipLabel(`✓ Mark · ${shortName}`),
      habitName: name,
      date,
      completed: true,
    });
  }
  if (mode === "logged" || mode === "pair") {
    chips.push({
      id: `habit_unmark:${slugKey}:${date}`,
      kind: "habit_unmark",
      label: sanitizeActionChipLabel(
        mode === "logged" ? `↩ Undo · ${shortName}` : `Not yet · ${shortName}`,
      ),
      habitName: name,
      date,
      completed: false,
    });
  }
  return chips;
}

/**
 * Builds Approve / Reject ActionChips backed by an existing `JarvisProposal` ID.
 */
export function buildProposalActionChips(proposal: {
  id: string;
  approveLabel?: string;
  rejectLabel?: string;
}): ProposalActionChip[] {
  const id = proposal.id.trim();
  if (!id) return [];
  return [
    {
      id: `proposal_approve:${id}`,
      kind: "proposal_approve",
      label: sanitizeActionChipLabel(proposal.approveLabel ?? "Approve", 24),
      proposalId: id,
    },
    {
      id: `proposal_reject:${id}`,
      kind: "proposal_reject",
      label: sanitizeActionChipLabel(proposal.rejectLabel ?? "Not yet", 24),
      proposalId: id,
    },
  ];
}

/**
 * Builds a Web/Telegram link chip opening a Gmail draft in Gmail UI (never sends email).
 */
export function buildGmailDraftActionChip(
  draftUrl: string,
  label = "Open Gmail Draft",
): GmailDraftActionChip {
  const safeUrl = draftUrl.trim() || "https://mail.google.com/mail/u/0/#drafts";
  return {
    id: `gmail_open_draft:${safeUrl.slice(-24)}`,
    kind: "gmail_open_draft",
    label: sanitizeActionChipLabel(label, 32),
    draftUrl: safeUrl,
  };
}

/**
 * Deduplicates and caps ActionChip lists while preserving order.
 */
export function mergeActionChips(
  groups: ReadonlyArray<ReadonlyArray<ActionChip>>,
  maxChips = 10,
): ActionChip[] {
  const seen = new Set<string>();
  const out: ActionChip[] = [];
  for (const group of groups) {
    for (const chip of group) {
      if (!chip || !chip.id || seen.has(chip.id)) continue;
      seen.add(chip.id);
      out.push({
        ...chip,
        label: sanitizeActionChipLabel(chip.label),
      });
      if (out.length >= maxChips) return out;
    }
  }
  return out;
}

/**
 * Validates unknown metadata payloads (DB JSON, SSE payloads, notification metadata)
 * into clean, ID-safe `ActionChip[]` arrays.
 */
export function sanitizeActionChips(raw: unknown): ActionChip[] {
  if (!Array.isArray(raw)) return [];
  const valid: ActionChip[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object" || Array.isArray(entry)) continue;
    const obj = entry as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    const kind = obj.kind;
    const rawLabel = typeof obj.label === "string" ? obj.label : "";
    if (!id || !rawLabel) continue;
    const label = sanitizeActionChipLabel(rawLabel);

    if (
      (kind === "task_complete" || kind === "task_not_done") &&
      typeof obj.taskId === "string" &&
      typeof obj.taskTitle === "string"
    ) {
      valid.push({
        id,
        kind,
        label,
        taskId: obj.taskId,
        taskTitle: stripInternalIds(obj.taskTitle),
        completed: kind === "task_complete",
      });
    } else if (
      (kind === "habit_mark" || kind === "habit_unmark") &&
      typeof obj.habitName === "string" &&
      typeof obj.date === "string"
    ) {
      valid.push({
        id,
        kind,
        label,
        habitName: stripInternalIds(obj.habitName),
        date: obj.date,
        completed: kind === "habit_mark",
      });
    } else if (
      (kind === "proposal_approve" || kind === "proposal_reject") &&
      typeof obj.proposalId === "string"
    ) {
      valid.push({
        id,
        kind,
        label,
        proposalId: obj.proposalId,
      });
    } else if (
      kind === "gmail_open_draft" &&
      typeof obj.draftUrl === "string"
    ) {
      valid.push({
        id,
        kind,
        label,
        draftUrl: obj.draftUrl,
      });
    } else if (
      kind === "retry_turn" &&
      typeof obj.retryPrompt === "string" &&
      obj.retryPrompt.trim().length > 0
    ) {
      valid.push({
        id,
        kind,
        label,
        retryPrompt: stripInternalIds(obj.retryPrompt).trim().slice(0, 500),
      });
    } else if (
      kind === "browser_open_external" &&
      typeof obj.url === "string" &&
      /^https?:\/\//i.test(obj.url.trim())
    ) {
      valid.push({
        id,
        kind,
        label,
        url: obj.url.trim().slice(0, 2000),
        ...(typeof obj.siteLabel === "string"
          ? { siteLabel: stripInternalIds(obj.siteLabel).slice(0, 40) }
          : {}),
      });
    } else if (
      kind === "browser_start_docker" &&
      typeof obj.url === "string" &&
      /^https?:\/\//i.test(obj.url.trim())
    ) {
      valid.push({
        id,
        kind,
        label,
        url: obj.url.trim().slice(0, 2000),
        ...(typeof obj.objective === "string"
          ? { objective: stripInternalIds(obj.objective).slice(0, 400) }
          : {}),
        ...(typeof obj.mode === "string"
          ? { mode: obj.mode.slice(0, 32) }
          : {}),
      });
    } else if (
      kind === "open_route" &&
      typeof obj.route === "string" &&
      obj.route.trim().startsWith("/admin")
    ) {
      valid.push({
        id,
        kind,
        label,
        route: obj.route.trim().slice(0, 120),
      });
    }
  }
  return mergeActionChips([valid]);
}
