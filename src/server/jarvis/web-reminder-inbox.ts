/**
 * @file web-reminder-inbox.ts
 * @description Short-lived web reminder inbox backed by Upstash Redis
 *              (`jarvis:web-reminders:v1`) with a process-local in-memory fallback
 *              when Redis is unconfigured. Deduplicates notices by `reminder.id`
 *              so cron retries never stack duplicate banners.
 *
 * @responsibilities
 * - Publish due reminder notices into `jarvis:web-reminders:v1` with a 6-hour TTL.
 * - Deduplicate notices strictly by `reminder.id`.
 * - List active non-expired reminder notices for Center polling.
 * - Dismiss individual notices from the inbox.
 * - Support injectable Redis clients and clocks for database-free unit tests.
 *
 * @dependencies
 * - src/server/jarvis/circuit-breaker.ts: getUpstashRedisClient
 *
 * @usedBy
 * - src/server/jarvis/briefing-dispatcher.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { getUpstashRedisClient } from "./circuit-breaker";
import { getDueReminders } from "./reminder-repository";

export const WEB_REMINDERS_INBOX_KEY = "jarvis:web-reminders:v1";
export const WEB_REMINDERS_TTL_SECONDS = 6 * 60 * 60;

export interface WebReminderNotice {
  id: string;
  message: string;
  dueAt: string;
  recurrence: string;
  publishedAt: string;
}

export interface WebReminderInboxRedisClient {
  get<T = unknown>(key: string): Promise<T | null>;
  set(key: string, value: unknown, opts?: { ex: number }): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export interface WebReminderInboxOptions {
  redis?: WebReminderInboxRedisClient | null;
  now?: Date;
}

const localWebReminderMap = new Map<string, WebReminderNotice>();

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

async function resolveRedisForReminders(
  redisOverride?: WebReminderInboxRedisClient | null,
): Promise<WebReminderInboxRedisClient | null> {
  if (redisOverride !== undefined) {
    return redisOverride;
  }
  if (isTestRuntime() && !process.env.UPSTASH_REDIS_REST_URL) {
    return null;
  }
  try {
    return (await getUpstashRedisClient()) as WebReminderInboxRedisClient | null;
  } catch {
    return null;
  }
}

function isNoticeFresh(notice: WebReminderNotice, nowMs: number): boolean {
  const publishedMs = new Date(notice.publishedAt).getTime();
  if (!Number.isFinite(publishedMs)) return false;
  return nowMs - publishedMs < WEB_REMINDERS_TTL_SECONDS * 1000;
}

function parseRawNotices(raw: unknown, nowMs: number): WebReminderNotice[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];

  const deduped = new Map<string, WebReminderNotice>();
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (
      typeof obj.id !== "string" ||
      typeof obj.message !== "string" ||
      typeof obj.dueAt !== "string" ||
      typeof obj.publishedAt !== "string"
    ) {
      continue;
    }
    const notice: WebReminderNotice = {
      id: obj.id,
      message: obj.message,
      dueAt: obj.dueAt,
      recurrence: typeof obj.recurrence === "string" ? obj.recurrence : "once",
      publishedAt: obj.publishedAt,
    };
    if (isNoticeFresh(notice, nowMs) && !deduped.has(notice.id)) {
      deduped.set(notice.id, notice);
    }
  }

  return sortNotices(Array.from(deduped.values()));
}

function sortNotices(notices: WebReminderNotice[]): WebReminderNotice[] {
  return [...notices].sort(
    (a, b) => new Date(a.dueAt).getTime() - new Date(b.dueAt).getTime(),
  );
}

function readLocalNotices(nowMs: number): WebReminderNotice[] {
  for (const [id, notice] of localWebReminderMap.entries()) {
    if (!isNoticeFresh(notice, nowMs)) {
      localWebReminderMap.delete(id);
    }
  }
  return sortNotices(Array.from(localWebReminderMap.values()));
}

function writeLocalNotices(notices: WebReminderNotice[]): void {
  localWebReminderMap.clear();
  for (const notice of notices) {
    localWebReminderMap.set(notice.id, notice);
  }
}

/**
 * Clears process-local in-memory web reminders (for unit test isolation).
 */
export function clearInMemoryWebRemindersForTests(): void {
  localWebReminderMap.clear();
}

/**
 * Lists active non-expired due reminder notices from Upstash Redis (or local fallback).
 */
export async function listWebReminderNotices(
  options?: WebReminderInboxOptions,
): Promise<WebReminderNotice[]> {
  const nowMs = (options?.now ?? new Date()).getTime();
  const redis = await resolveRedisForReminders(options?.redis);

  if (redis) {
    try {
      const raw = await redis.get(WEB_REMINDERS_INBOX_KEY);
      return parseRawNotices(raw, nowMs);
    } catch {
      return readLocalNotices(nowMs);
    }
  }

  return readLocalNotices(nowMs);
}

/**
 * Publishes any due DB reminders into the web inbox without advancing them.
 * Used by Center visibility polling so open tabs do not wait for cron.
 */
export async function syncDueRemindersToWebInbox(
  options?: WebReminderInboxOptions,
): Promise<WebReminderNotice[]> {
  const now = options?.now ?? new Date();
  const due = await getDueReminders(now);
  for (const reminder of due) {
    await publishWebReminderNotice(
      {
        id: reminder.id,
        message: reminder.message || reminder.title,
        dueAt: reminder.dueAt,
        recurrence: reminder.recurrence,
      },
      { ...options, now },
    );
  }
  return listWebReminderNotices({ ...options, now });
}

/**
 * Publishes a due reminder notice into the web inbox, deduplicated by `id`.
 */
export async function publishWebReminderNotice(
  input: {
    id: string;
    message: string;
    dueAt: string | Date;
    recurrence?: string;
  },
  options?: WebReminderInboxOptions,
): Promise<WebReminderNotice[]> {
  const now = options?.now ?? new Date();
  const nowMs = now.getTime();
  const cleanId = input.id.trim();
  const cleanMessage = input.message.trim();
  if (!cleanId || !cleanMessage) {
    return listWebReminderNotices(options);
  }

  const dueAtIso =
    input.dueAt instanceof Date
      ? input.dueAt.toISOString()
      : new Date(input.dueAt).toISOString();

  const redis = await resolveRedisForReminders(options?.redis);

  if (redis) {
    try {
      const existing = parseRawNotices(
        await redis.get(WEB_REMINDERS_INBOX_KEY),
        nowMs,
      );
      if (existing.some((n) => n.id === cleanId)) {
        return existing;
      }
      const next = sortNotices([
        ...existing,
        {
          id: cleanId,
          message: cleanMessage,
          dueAt: dueAtIso,
          recurrence: input.recurrence ?? "once",
          publishedAt: now.toISOString(),
        },
      ]);
      await redis.set(WEB_REMINDERS_INBOX_KEY, next, {
        ex: WEB_REMINDERS_TTL_SECONDS,
      });
      return next;
    } catch {
      // Fall back to in-memory map if Redis fails
    }
  }

  const existingLocal = readLocalNotices(nowMs);
  if (existingLocal.some((n) => n.id === cleanId)) {
    return existingLocal;
  }

  const nextLocal = sortNotices([
    ...existingLocal,
    {
      id: cleanId,
      message: cleanMessage,
      dueAt: dueAtIso,
      recurrence: input.recurrence ?? "once",
      publishedAt: now.toISOString(),
    },
  ]);
  writeLocalNotices(nextLocal);
  return nextLocal;
}

/**
 * Removes a reminder notice from the web inbox when dismissed in Center.
 */
export async function dismissWebReminderNotice(
  reminderId: string,
  options?: WebReminderInboxOptions,
): Promise<WebReminderNotice[]> {
  const cleanId = reminderId.trim();
  const nowMs = (options?.now ?? new Date()).getTime();
  const redis = await resolveRedisForReminders(options?.redis);

  if (redis) {
    try {
      const existing = parseRawNotices(
        await redis.get(WEB_REMINDERS_INBOX_KEY),
        nowMs,
      );
      const next = existing.filter((n) => n.id !== cleanId);
      if (next.length === 0) {
        await redis.del(WEB_REMINDERS_INBOX_KEY);
      } else {
        await redis.set(WEB_REMINDERS_INBOX_KEY, next, {
          ex: WEB_REMINDERS_TTL_SECONDS,
        });
      }
      return next;
    } catch {
      // Fall back to in-memory map if Redis fails
    }
  }

  const existingLocal = readLocalNotices(nowMs);
  const nextLocal = existingLocal.filter((n) => n.id !== cleanId);
  writeLocalNotices(nextLocal);
  return nextLocal;
}
