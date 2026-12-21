/**
 * @file chat-limits.ts
 * @description Shared client-side input limits, Unicode codepoint counting (matching Python
 *              `len(s)`), meaningful section chunking, error sanitization, and draft/turn helpers.
 */

export const MAX_TURN_CHARS = 24_000;
export const MAX_TURN_UTF8_BYTES = 120_000;
export const WARN_PASTE_CHARS = 12_000;
export const IMPORT_CHUNK_CHARS = 8_000;
export const MAX_IMPORT_BYTES = 500_000;
export const MAX_IMPORT_CHUNKS = 40;
export const LONG_PASTE_CHARS = 480;
export const LONG_PASTE_LINES = 8;

const textEncoder =
  typeof TextEncoder !== "undefined" ? new TextEncoder() : null;

/** Count Unicode scalar values (codepoints) identically to Python `len(str)`. */
export function countCodePoints(text: string): number {
  let count = 0;
  for (const _ch of text) {
    void _ch;
    count += 1;
  }
  return count;
}

/** Measure exact UTF-8 byte size for bounded request validation. */
export function utf8ByteLength(text: string): number {
  if (textEncoder) return textEncoder.encode(text).byteLength;
  let bytes = 0;
  for (const ch of text) {
    const code = ch.codePointAt(0) ?? 0;
    if (code <= 0x7f) bytes += 1;
    else if (code <= 0x7ff) bytes += 2;
    else if (code <= 0xffff) bytes += 3;
    else bytes += 4;
  }
  return bytes;
}

/** Return true if a user message should render in the compact charcoal long-paste card. */
export function isLongPaste(text: string): boolean {
  if (countCodePoints(text) >= LONG_PASTE_CHARS) return true;
  let lines = 1;
  for (let i = 0; i < text.length; i += 1) {
    if (text.charCodeAt(i) === 10) {
      lines += 1;
      if (lines >= LONG_PASTE_LINES) return true;
    }
  }
  return false;
}

export function createTurnId(): string {
  if (
    typeof crypto !== "undefined" &&
    typeof crypto.randomUUID === "function"
  ) {
    return crypto.randomUUID();
  }
  return `turn-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
}

export function normalizeForHash(text: string): string {
  return text.trim().toLowerCase().replace(/\s+/g, " ");
}

function quickContentHash(text: string): string {
  // Deterministic FNV-1a 64-bit hex digest for client-side preview deduplication.
  let h1 = 0x811c9dc5;
  let h2 = 0x01000193;
  const norm = normalizeForHash(text);
  for (let i = 0; i < norm.length; i += 1) {
    const c = norm.charCodeAt(i);
    h1 ^= c;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= c + i;
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  return (
    (h1 >>> 0).toString(16).padStart(8, "0") +
    (h2 >>> 0).toString(16).padStart(8, "0")
  );
}

export interface PreviewSection {
  index: number;
  heading: string;
  content: string;
  charCount: number;
  hash: string;
  duplicate: boolean;
  overLimit: boolean;
}

/**
 * Split oversized text by Markdown headings and paragraphs while preserving
 * the final paragraph verbatim and flagging duplicates.
 */
export function splitIntoPreviewSections(
  text: string,
  maxChunkChars = IMPORT_CHUNK_CHARS,
  maxChunks = MAX_IMPORT_CHUNKS,
): PreviewSection[] {
  const clean = text.trim();
  if (!clean) return [];

  const headingParts =
    countCodePoints(clean) <= maxChunkChars
      ? [clean]
      : clean
          .split(/(?=^#{1,4}\s+\S)/m)
          .map((s) => s.trim())
          .filter(Boolean);

  const units: string[] = [];
  for (const part of headingParts) {
    if (countCodePoints(part) <= maxChunkChars) {
      units.push(part);
      continue;
    }
    for (const para of part.split(/\n{2,}/)) {
      const p = para.trim();
      if (!p) continue;
      if (countCodePoints(p) <= maxChunkChars) {
        units.push(p);
      } else {
        const chars = Array.from(p);
        let start = 0;
        while (start < chars.length) {
          let end = Math.min(chars.length, start + maxChunkChars);
          if (end < chars.length) {
            const slice = chars.slice(start, end).join("");
            const ws = slice.lastIndexOf(" ");
            if (ws > maxChunkChars / 2) {
              end = start + ws;
            }
          }
          const chunk = chars.slice(start, end).join("").trim();
          if (chunk) units.push(chunk);
          start = end;
        }
      }
    }
  }

  const rawChunks: string[] = [];
  let buf: string[] = [];
  let bufLen = 0;
  for (const unit of units) {
    const unitLen = countCodePoints(unit);
    const addLen = unitLen + (buf.length > 0 ? 2 : 0);
    if (buf.length > 0 && bufLen + addLen > maxChunkChars) {
      rawChunks.push(buf.join("\n\n"));
      buf = [unit];
      bufLen = unitLen;
    } else {
      buf.push(unit);
      bufLen += addLen;
    }
  }
  if (buf.length > 0) {
    rawChunks.push(buf.join("\n\n"));
  }

  const seen = new Set<string>();
  return rawChunks.map((content, index) => {
    const hash = quickContentHash(content);
    const duplicate = seen.has(hash);
    seen.add(hash);
    const firstLine =
      content
        .split("\n")
        .map((ln) => ln.trim().replace(/^#+\s*/, ""))
        .find(Boolean) ?? `Section ${index + 1}`;
    return {
      index,
      heading: firstLine.slice(0, 80),
      content,
      charCount: countCodePoints(content),
      hash,
      duplicate,
      overLimit: index >= maxChunks,
    };
  });
}

/**
 * Convert HTTP errors into short, actionable, user-safe messages.
 * Never exposes raw request bodies, private payloads, or stack traces.
 */
export function sanitizeErrorMessage(
  status: number,
  payload: unknown,
  fallback = "Could not complete this request. Please retry.",
): string {
  if (payload && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    const errObj =
      rec.error && typeof rec.error === "object"
        ? (rec.error as Record<string, unknown>)
        : null;
    const msg =
      typeof errObj?.message === "string"
        ? errObj.message
        : typeof rec.detail === "string"
          ? rec.detail
          : null;
    if (msg && msg.length <= 240 && !/traceback|stack|select\s+/i.test(msg)) {
      return msg;
    }
  }
  if (status === 401 || status === 403)
    return "Your session expired. Sign in again and retry your saved draft.";
  if (status === 409)
    return "This message is already being processed. Wait a moment before retrying.";
  if (status === 413)
    return `Message exceeds the ${MAX_TURN_CHARS.toLocaleString()}-character limit. Use Private Import to split it safely.`;
  if (status === 422)
    return "Message format could not be validated. Review and retry your draft.";
  if (status === 429)
    return "Rate limit reached. Wait a few seconds and retry.";
  if (status === 502 || status === 503 || status === 504)
    return "Assistant backend is temporarily unavailable. Your draft is preserved — retry shortly.";
  return fallback;
}

/**
 * Slice a long transcript so 500-message conversations stay responsive without
 * mounting every node simultaneously.
 */
export function windowMessages<T>(
  messages: T[],
  visibleCount: number,
): { visible: T[]; hiddenCount: number } {
  const safeCount = Math.max(10, visibleCount);
  if (messages.length <= safeCount) {
    return { visible: messages, hiddenCount: 0 };
  }
  const hiddenCount = messages.length - safeCount;
  return { visible: messages.slice(hiddenCount), hiddenCount };
}

/**
 * Decide whether a draft failure should restore text into the composer without
 * clobbering newer text the user typed while the request was in flight.
 */
export function mergeDraftOnFailure(
  currentInput: string,
  failedDraft: string,
): string {
  if (!currentInput.trim()) return failedDraft;
  return currentInput;
}

/** Deduplicate optimistic vs persisted messages cleanly by `clientTurnId` or `id`. */
export function reconcilePersistedMessages<
  T extends { id: string; role: string; clientTurnId?: string | null },
>(persisted: T[], localPending: T[]): T[] {
  const knownIds = new Set(persisted.map((m) => m.id));
  const knownTurnIds = new Set(
    persisted
      .filter((m) => m.role === "user" && m.clientTurnId)
      .map((m) => String(m.clientTurnId)),
  );
  const keepLocal = localPending.filter((m) => {
    if (knownIds.has(m.id)) return false;
    if (m.role === "user" && m.clientTurnId && knownTurnIds.has(m.clientTurnId))
      return false;
    return true;
  });
  return [...persisted, ...keepLocal];
}
