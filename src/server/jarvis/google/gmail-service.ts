/**
 * @file gmail-service.ts
 * @description Read & Draft-ONLY Gmail REST v1 service for JARVIS v8.
 *              Strictly uses `googleAuthorizedFetch` and NEVER sends messages
 *              (`/messages/send` is blocked at the auth transport layer).
 *              All thread bodies and snippets pass through `redactSecrets()`,
 *              bodies are capped at 4,000 characters, and `createGmailDraft()`
 *              emits an interactive `gmail_open_draft` ActionChip.
 *
 * @responsibilities
 * - Search emails with concise metadata (`from`, `subject`, `snippet`, `isUnread`).
 * - Read and sanitize Gmail thread contents (MIME decoding + 4,000-char cap + `redactSecrets`).
 * - Create RFC 2822 Gmail drafts and return clickable `draftUrl` + `ActionChip`.
 * - Extract structured candidate action items from unread/recent emails.
 *
 * @dependencies
 * - ../formatters/outbound-formatter: buildGmailDraftActionChip, stripInternalIds, ActionChip
 * - ../redaction: redactSecrets
 * - ./google-auth: googleAuthorizedFetch, GoogleRedisClient, OptionalGooglePrismaClient
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/briefing-dispatcher.ts
 * - tests/jarvis-v8-m3.test.ts
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import {
  buildGmailDraftActionChip,
  stripInternalIds,
  type GmailDraftActionChip,
} from "../formatters/outbound-formatter";
import { redactSecrets } from "../redaction";
import {
  googleAuthorizedFetch,
  type GoogleRedisClient,
  type OptionalGooglePrismaClient,
} from "./google-auth";

const GMAIL_API_BASE = "https://gmail.googleapis.com/gmail/v1/users/me";
const MAX_EMAIL_THREAD_CHARS = 4000;

export interface GmailDeps {
  prisma?: OptionalGooglePrismaClient | null;
  redis?: GoogleRedisClient | null;
  fetchImpl?: typeof fetch;
}

export interface GmailSearchResultItem {
  handle: string;
  threadId: string;
  subject: string;
  from: string;
  dateLabel: string;
  snippet: string;
  isUnread: boolean;
}

export interface GmailThreadContent {
  threadId: string;
  subject: string;
  participants: string[];
  messageCount: number;
  body: string;
  truncated: boolean;
}

export interface GmailDraftReceipt {
  ok: true;
  draftId: string;
  messageId: string | null;
  draftUrl: string;
  to: string;
  subject: string;
  actionChip: GmailDraftActionChip;
}

interface RawGmailHeader {
  name?: string;
  value?: string;
}

interface RawGmailPart {
  mimeType?: string;
  body?: { data?: string };
  parts?: RawGmailPart[];
}

interface RawGmailMessage {
  id?: string;
  threadId?: string;
  snippet?: string;
  labelIds?: string[];
  payload?: {
    headers?: RawGmailHeader[];
    mimeType?: string;
    body?: { data?: string };
    parts?: RawGmailPart[];
  };
}

function getHeaderValue(
  headers: RawGmailHeader[] | undefined,
  targetName: string,
): string {
  const found = (headers ?? []).find(
    (h) => h.name?.toLowerCase() === targetName.toLowerCase(),
  );
  return found?.value?.trim() || "";
}

function decodeBase64Url(encoded?: string): string {
  if (!encoded) return "";
  const base64 = encoded.replace(/-/g, "+").replace(/_/g, "/");
  const pad = base64.length % 4;
  const padded = pad ? `${base64}${"=".repeat(4 - pad)}` : base64;
  return Buffer.from(padded, "base64").toString("utf8");
}

function stripHtmlTagsToText(html: string): string {
  return html
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<br\s*\/?>/gi, "\n")
    .replace(/<\/p>/gi, "\n")
    .replace(/<[^>]+>/g, " ")
    .replace(/&nbsp;/gi, " ")
    .replace(/&amp;/gi, "&")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/[ \t]+/g, " ")
    .replace(/\n{3,}/g, "\n\n")
    .trim();
}

function extractBodyFromPayload(payload?: RawGmailMessage["payload"]): string {
  if (!payload) return "";

  const walkParts = (
    parts: RawGmailPart[] | undefined,
    mime: string,
  ): string => {
    if (!parts) return "";
    for (const p of parts) {
      if (p.mimeType?.toLowerCase() === mime && p.body?.data) {
        return decodeBase64Url(p.body.data);
      }
      if (p.parts) {
        const nested = walkParts(p.parts, mime);
        if (nested) return nested;
      }
    }
    return "";
  };

  const plainPart = walkParts(payload.parts, "text/plain");
  if (plainPart) return plainPart.trim();

  const htmlPart = walkParts(payload.parts, "text/html");
  if (htmlPart) return stripHtmlTagsToText(htmlPart);

  if (payload.body?.data) {
    const raw = decodeBase64Url(payload.body.data);
    return payload.mimeType?.toLowerCase() === "text/html"
      ? stripHtmlTagsToText(raw)
      : raw.trim();
  }
  return "";
}

function encodeBase64Url(rawUtf8: string): string {
  return Buffer.from(rawUtf8, "utf8")
    .toString("base64")
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function encodeRfc2047Subject(subject: string): string {
  if (/^[\x20-\x7e]*$/.test(subject)) return subject;
  return `=?UTF-8?B?${Buffer.from(subject, "utf8").toString("base64")}?=`;
}

/**
 * Searches recent Gmail threads/messages using Gmail search query syntax (`is:unread`,
 * `from:...`, keywords). Applies secret redaction cleanly to snippets.
 */
export async function searchEmails(
  params: {
    query?: string;
    unreadOnly?: boolean;
    maxResults?: number;
  } = {},
  deps?: GmailDeps,
): Promise<GmailSearchResultItem[]> {
  const maxResults = Math.min(8, Math.max(1, params.maxResults ?? 5));
  const rawQuery = (params.query ?? "").trim();
  const effectiveQuery = params.unreadOnly
    ? rawQuery
      ? `is:unread (${rawQuery})`
      : "is:unread"
    : rawQuery || "in:inbox";

  const listUrl = new URL(`${GMAIL_API_BASE}/messages`);
  listUrl.searchParams.set("q", effectiveQuery);
  listUrl.searchParams.set("maxResults", String(maxResults));

  const listRes = await googleAuthorizedFetch(
    listUrl.toString(),
    { method: "GET" },
    deps,
  );
  const listJson = (await listRes.json().catch(() => null)) as {
    messages?: Array<{ id?: string; threadId?: string }>;
    error?: { message?: string };
  } | null;

  if (!listRes.ok) {
    throw new Error(
      listJson?.error?.message ||
        `Gmail search failed (HTTP ${listRes.status}).`,
    );
  }

  const refs = (listJson?.messages ?? []).slice(0, maxResults);
  if (refs.length === 0) return [];

  const detailFetches = refs.map(
    async (ref, idx): Promise<GmailSearchResultItem | null> => {
      if (!ref.id) return null;
      const msgUrl = new URL(
        `${GMAIL_API_BASE}/messages/${encodeURIComponent(ref.id)}`,
      );
      msgUrl.searchParams.set("format", "metadata");
      msgUrl.searchParams.append("metadataHeaders", "From");
      msgUrl.searchParams.append("metadataHeaders", "Subject");
      msgUrl.searchParams.append("metadataHeaders", "Date");

      const msgRes = await googleAuthorizedFetch(
        msgUrl.toString(),
        { method: "GET" },
        deps,
      );
      if (!msgRes.ok) return null;
      const msgJson = (await msgRes
        .json()
        .catch(() => null)) as RawGmailMessage | null;
      if (!msgJson) return null;

      const headers = msgJson.payload?.headers;
      const subject = stripInternalIds(
        redactSecrets(getHeaderValue(headers, "Subject") || "(No subject)"),
      ).trim();
      const from = stripInternalIds(
        redactSecrets(getHeaderValue(headers, "From") || "Unknown sender"),
      ).trim();
      const dateLabel = getHeaderValue(headers, "Date").slice(0, 32);
      const snippet = stripInternalIds(redactSecrets(msgJson.snippet || ""))
        .trim()
        .slice(0, 200);

      return {
        handle: `e${idx + 1}`,
        threadId: msgJson.threadId || ref.threadId || ref.id,
        subject,
        from,
        dateLabel,
        snippet,
        isUnread: Boolean(msgJson.labelIds?.includes("UNREAD")),
      };
    },
  );

  const resolved = await Promise.all(detailFetches);
  return resolved.filter(
    (item): item is GmailSearchResultItem => item !== null,
  );
}

/**
 * Reads a Gmail thread by thread ID or subject/sender search query, applies `redactSecrets()`,
 * and truncates the combined thread transcript strictly to 4,000 characters.
 */
export async function readEmailThread(
  params: { threadIdOrQuery: string },
  deps?: GmailDeps,
): Promise<GmailThreadContent | null> {
  const input = params.threadIdOrQuery.trim();
  if (!input) return null;

  let targetThreadId = input;
  if (/\s/.test(input) || /^e\d+$/i.test(input) || input.includes("@")) {
    const query = /^e\d+$/i.test(input) ? "in:inbox" : input;
    const matches = await searchEmails({ query, maxResults: 5 }, deps);
    if (/^e\d+$/i.test(input)) {
      const idx = Number.parseInt(input.slice(1), 10) - 1;
      targetThreadId = matches[idx]?.threadId ?? "";
    } else {
      targetThreadId = matches[0]?.threadId ?? "";
    }
    if (!targetThreadId) return null;
  }

  const url = `${GMAIL_API_BASE}/threads/${encodeURIComponent(targetThreadId)}?format=full`;
  const res = await googleAuthorizedFetch(url, { method: "GET" }, deps);
  if (res.status === 404) return null;

  const json = (await res.json().catch(() => null)) as {
    id?: string;
    messages?: RawGmailMessage[];
    error?: { message?: string };
  } | null;

  if (!res.ok || !json?.messages?.length) {
    if (!res.ok) {
      throw new Error(
        json?.error?.message ||
          `Gmail read thread failed (HTTP ${res.status}).`,
      );
    }
    return null;
  }

  const participantsSet = new Set<string>();
  let firstSubject = "";
  const sections: string[] = [];

  for (const msg of json.messages) {
    const headers = msg.payload?.headers;
    const from = redactSecrets(getHeaderValue(headers, "From") || "Unknown");
    const subject = redactSecrets(getHeaderValue(headers, "Subject") || "");
    const date = getHeaderValue(headers, "Date");
    if (!firstSubject && subject) firstSubject = subject;
    participantsSet.add(from);

    const decodedBody =
      extractBodyFromPayload(msg.payload) || msg.snippet || "";
    const safeBody = redactSecrets(decodedBody).trim();
    sections.push(`From: ${from}${date ? ` (${date})` : ""}\n${safeBody}`);
  }

  const joined = stripInternalIds(sections.join("\n\n---\n\n"));
  const truncated = joined.length > MAX_EMAIL_THREAD_CHARS;
  const capped = truncated
    ? `${joined.slice(0, MAX_EMAIL_THREAD_CHARS - 16).trimEnd()}\n[truncated]`
    : joined;

  return {
    threadId: json.id || targetThreadId,
    subject: stripInternalIds(firstSubject || "(No subject)"),
    participants: Array.from(participantsSet).slice(0, 6),
    messageCount: json.messages.length,
    body: capped,
    truncated,
  };
}

/**
 * Creates a Gmail DRAFT ONLY (never sends emails) and returns a clickable
 * `gmail_open_draft` ActionChip opening Gmail Drafts UI.
 */
export async function createGmailDraft(
  input: {
    to: string;
    subject: string;
    body: string;
    threadId?: string;
  },
  deps?: GmailDeps,
): Promise<GmailDraftReceipt> {
  const safeTo = redactSecrets(input.to.trim());
  const safeSubject = stripInternalIds(redactSecrets(input.subject.trim()));
  const safeBody = redactSecrets(input.body.trim());

  const mimeLines = [
    `To: ${safeTo}`,
    `Subject: ${encodeRfc2047Subject(safeSubject)}`,
    "MIME-Version: 1.0",
    "Content-Type: text/plain; charset=utf-8",
    "",
    safeBody,
  ];
  const rawMime = encodeBase64Url(mimeLines.join("\r\n"));

  const url = `${GMAIL_API_BASE}/drafts`;
  const res = await googleAuthorizedFetch(
    url,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        message: {
          raw: rawMime,
          ...(input.threadId ? { threadId: input.threadId } : {}),
        },
      }),
    },
    deps,
  );

  const json = (await res.json().catch(() => null)) as {
    id?: string;
    message?: { id?: string; threadId?: string };
    error?: { message?: string };
  } | null;

  if (!res.ok || !json?.id) {
    throw new Error(
      json?.error?.message ||
        `Gmail draft creation failed (HTTP ${res.status}).`,
    );
  }

  const composeRef = json.message?.id || json.id;
  const draftUrl = `https://mail.google.com/mail/u/0/#drafts?compose=${encodeURIComponent(composeRef)}`;

  return {
    ok: true,
    draftId: json.id,
    messageId: json.message?.id ?? null,
    draftUrl,
    to: safeTo,
    subject: safeSubject,
    actionChip: buildGmailDraftActionChip(draftUrl, "Open Gmail Draft"),
  };
}

/**
 * Scans recent/unread emails and returns sanitized actionable follow-up suggestions
 * (without writing any DB tasks or sending mail automatically).
 */
export async function extractEmailActionItems(
  params: { query?: string; unreadOnly?: boolean; maxResults?: number } = {},
  deps?: GmailDeps,
): Promise<
  Array<{
    from: string;
    subject: string;
    suggestedTaskTitle: string;
    priority: "medium" | "high" | "urgent";
    snippet: string;
  }>
> {
  const messages = await searchEmails(
    {
      query: params.query,
      unreadOnly: params.unreadOnly ?? true,
      maxResults: params.maxResults ?? 6,
    },
    deps,
  );

  const urgentRe =
    /\b(urgent|asap|deadline|today|interview|offer|invoice|due)\b/i;
  const actionItems = [];

  for (const m of messages) {
    const combined = `${m.subject} ${m.snippet}`;
    const priority: "medium" | "high" | "urgent" =
      /\b(urgent|asap|overdue)\b/i.test(combined)
        ? "urgent"
        : urgentRe.test(combined)
          ? "high"
          : "medium";
    const senderName = m.from
      .replace(/<[^>]+>/g, "")
      .replace(/"/g, "")
      .trim();
    actionItems.push({
      from: m.from,
      subject: m.subject,
      suggestedTaskTitle: stripInternalIds(
        `Reply/Follow up: ${m.subject}${senderName ? ` (${senderName})` : ""}`,
      ).slice(0, 120),
      priority,
      snippet: m.snippet,
    });
  }

  return actionItems;
}
