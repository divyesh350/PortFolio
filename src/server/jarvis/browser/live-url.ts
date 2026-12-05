/**
 * @file live-url.ts
 * @description Redis-only storage for Browserless live URLs.
 *              The URL is a bearer secret: never written to Postgres, logs, or Telegram.
 *
 * @author Divyesh
 * @created 2026-12-03
 */

import { BROWSER_COMMAND_PREFIX, BROWSER_LIVE_URL_PREFIX } from "./constants";

export interface BrowserRedis {
  get(key: string): Promise<unknown>;
  set(key: string, value: string, opts?: { ex?: number }): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

const LIVE_HOST_RE =
  /(?:browserless\.io|onkernel\.com|kernel\.sh|anchorbrowser\.io)/i;

const SECRET_KEYS = new Set([
  "liveURL",
  "liveUrl",
  "live_view_url",
  "liveURLId",
  "cdpUrl",
  "cdp_ws_url",
  "cdpWsUrl",
  "wsEndpoint",
  "token",
  "browserlessToken",
  "kernelApiKey",
  "anchorApiKey",
  "apiKey",
  "authorization",
]);

export function browserLiveUrlKey(sessionId: string): string {
  return `${BROWSER_LIVE_URL_PREFIX}${sessionId}`;
}

export function browserCommandKey(sessionId: string): string {
  return `${BROWSER_COMMAND_PREFIX}${sessionId}`;
}

export function omitBrowserSecrets(value: unknown): unknown {
  if (Array.isArray(value))
    return value.map((item) => omitBrowserSecrets(item));
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, nested] of Object.entries(
      value as Record<string, unknown>,
    )) {
      if (SECRET_KEYS.has(key)) continue;
      out[key] = omitBrowserSecrets(nested);
    }
    return out;
  }
  if (typeof value === "string" && LIVE_HOST_RE.test(value)) {
    return "[REDACTED_LIVE_URL]";
  }
  return value;
}

export function assertTextHasNoLiveUrl(text: string): void {
  if (
    LIVE_HOST_RE.test(text) ||
    /liveURL/i.test(text) ||
    /live_view_url/i.test(text) ||
    /cdp_ws_url/i.test(text)
  ) {
    throw new Error(
      "Refusing to send a live browser URL outside the admin session.",
    );
  }
}

export function buildBrowserWatchNotice(input: {
  site: string;
  status: string;
  summary: string;
}): string {
  const text = `Browser ${input.status} on ${input.site}. ${input.summary} Open Career or Chat in admin to watch and approve. The live view is not sent here.`;
  assertTextHasNoLiveUrl(text);
  return text;
}

export async function storeLiveUrl(
  redis: BrowserRedis,
  sessionId: string,
  liveUrl: string,
  ttlSeconds: number,
): Promise<void> {
  const ttl = Math.max(30, Math.min(3600, Math.floor(ttlSeconds)));
  await redis.set(browserLiveUrlKey(sessionId), liveUrl, { ex: ttl });
}

export async function readLiveUrl(
  redis: BrowserRedis | null,
  sessionId: string,
): Promise<string | null> {
  if (!redis) return null;
  const raw = await redis.get(browserLiveUrlKey(sessionId));
  return typeof raw === "string" && raw.startsWith("http") ? raw : null;
}

export async function clearLiveUrl(
  redis: BrowserRedis | null,
  sessionId: string,
): Promise<void> {
  if (!redis) return;
  await redis.del(browserLiveUrlKey(sessionId));
}

function coerceCommandList(raw: unknown): string[] {
  if (Array.isArray(raw)) {
    return raw.filter((item): item is string => typeof item === "string");
  }
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw) as unknown;
      return Array.isArray(parsed)
        ? parsed.filter((item): item is string => typeof item === "string")
        : [];
    } catch {
      return [];
    }
  }
  return [];
}

export async function enqueueBrowserCommand(
  redis: BrowserRedis,
  sessionId: string,
  command: string,
): Promise<void> {
  const current = coerceCommandList(
    await redis.get(browserCommandKey(sessionId)),
  );
  current.push(command);
  await redis.set(browserCommandKey(sessionId), JSON.stringify(current), {
    ex: 3600,
  });
}

export async function takeBrowserCommands(
  redis: BrowserRedis,
  sessionId: string,
): Promise<string[]> {
  const key = browserCommandKey(sessionId);
  const commands = coerceCommandList(await redis.get(key));
  if (commands.length > 0) await redis.del(key);
  return commands;
}
