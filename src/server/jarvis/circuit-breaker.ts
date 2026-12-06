/**
 * @file circuit-breaker.ts
 * @description Manages provider & model cooldown states using Upstash Redis
 *              with automatic failover to an in-memory process-local map.
 *
 * @responsibilities
 * - Track cooling down models using key `cooldown:<provider>:<model>`.
 * - Determine cooldown duration for HTTP 429 (per-minute vs daily quota) and HTTP 503.
 * - Calculate time to next midnight in America/Los_Angeles for Gemini daily resets.
 * - Provide resilient fallback when Upstash Redis credentials are not configured.
 *
 * @dependencies
 * - @upstash/redis: Distributed serverless KV store
 *
 * @usedBy
 * - src/server/jarvis/llm-router.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { Redis } from "@upstash/redis";
import { resolveUpstashRedisRestConfig } from "./provider-secret-service";
import { recordApiUsage } from "./usage-log";

interface LocalCooldownEntry {
  expiresAt: number;
}

const localCooldownMap = new Map<string, LocalCooldownEntry>();
const SCHEMA_BREAKER_TTL_SECONDS = 24 * 60 * 60;
const NEGATIVE_UPSTASH_CACHE_MS = 30_000;
let redisClient: Redis | null = null;
let redisClientCacheKey: string | null = null;
let missingUpstashCheckedUntil = 0;
let loggedMissingUpstash = false;

/** Clears cached Upstash client and negative-lookup cooldown after secret updates. */
export function clearUpstashRedisClientCache(): void {
  redisClient = null;
  redisClientCacheKey = null;
  missingUpstashCheckedUntil = 0;
}

export async function getUpstashRedisClient(): Promise<Redis | null> {
  let url: string | null = process.env.UPSTASH_REDIS_REST_URL?.trim() || null;
  let token: string | null =
    process.env.UPSTASH_REDIS_REST_TOKEN?.trim() || null;

  if (!url || !token) {
    if (Date.now() < missingUpstashCheckedUntil) {
      return null;
    }
    try {
      const resolved = await resolveUpstashRedisRestConfig();
      url = resolved.url;
      token = resolved.token;
    } catch {
      // Running in unit tests or build step without injected Neon DATABASE_URL;
      // fall back cleanly to process-local in-memory cooldown/breaker maps.
      url = null;
      token = null;
    }
  }

  if (url && token) {
    missingUpstashCheckedUntil = 0;
    const cacheKey = `${url}::${token}`;
    if (redisClient && redisClientCacheKey === cacheKey) {
      return redisClient;
    }
    redisClient = new Redis({ url, token });
    redisClientCacheKey = cacheKey;
    return redisClient;
  }

  redisClient = null;
  redisClientCacheKey = null;
  missingUpstashCheckedUntil = Date.now() + NEGATIVE_UPSTASH_CACHE_MS;

  if (!loggedMissingUpstash) {
    console.warn(
      "[JARVIS CircuitBreaker] Upstash Redis URL or token is missing (settings or env). Using process-local in-memory cooldown map (cooldowns will not persist across Vercel serverless isolates).",
    );
    loggedMissingUpstash = true;
  }

  return null;
}

const getRedisClient = getUpstashRedisClient;

/**
 * Calculates remaining seconds until the next 00:00:00 midnight in America/Los_Angeles.
 * Used for Gemini free tier daily quota resets.
 */
export function getSecondsUntilMidnightLA(): number {
  const now = new Date();
  const laFormatter = new Intl.DateTimeFormat("en-US", {
    timeZone: "America/Los_Angeles",
    hourCycle: "h23",
    year: "numeric",
    month: "numeric",
    day: "numeric",
    hour: "numeric",
    minute: "numeric",
    second: "numeric",
  });

  const parts = Object.fromEntries(
    laFormatter.formatToParts(now).map((p) => [p.type, parseInt(p.value, 10)]),
  );

  const secondsPassedToday =
    (parts.hour ?? 0) * 3600 + (parts.minute ?? 0) * 60 + (parts.second ?? 0);

  const remaining = 86400 - secondsPassedToday;
  return Math.max(60, Math.min(86400, remaining));
}

/**
 * Inspects error payload to check if a 429 was caused by daily quota exhaustion.
 * Only explicit daily quota triggers (daily, per day, RPD) are treated as daily limits.
 * Generic per-minute spikes or RESOURCE_EXHAUSTED messages are NOT daily quotas.
 */
export function isDailyQuotaError(error: unknown): boolean {
  if (!error) return false;

  let message = "";
  if (typeof error === "string") {
    message = error;
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    try {
      message = JSON.stringify(error);
    } catch {
      message = String(error);
    }
  }

  const lower = message.toLowerCase();
  return (
    lower.includes("per day") ||
    lower.includes("per-day") ||
    lower.includes("daily") ||
    /\brpd\b/i.test(message)
  );
}

/**
 * Extracts explicit retry-after duration (in whole seconds, clamped 1..3600) from
 * HTTP response headers or provider error messages such as "Please try again in 30.99s".
 */
export function parseRetryAfterSeconds(error: unknown): number | null {
  if (!error) return null;

  const extractHeader = (headersObj: unknown): string | null => {
    if (!headersObj || typeof headersObj !== "object") return null;
    if (
      "entries" in headersObj &&
      typeof (headersObj as { entries?: unknown }).entries === "function"
    ) {
      for (const [k, v] of (
        headersObj as { entries: () => Iterable<[unknown, unknown]> }
      ).entries()) {
        if (typeof k === "string" && k.toLowerCase() === "retry-after") {
          if (typeof v === "string") return v;
          if (typeof v === "number") return String(v);
        }
      }
    }
    if (
      "get" in headersObj &&
      typeof (headersObj as { get?: unknown }).get === "function"
    ) {
      const getter = headersObj as { get: (k: string) => unknown };
      const val = getter.get("retry-after") ?? getter.get("Retry-After");
      return typeof val === "string" ? val : null;
    }
    const rec = headersObj as Record<string, unknown>;
    for (const [k, v] of Object.entries(rec)) {
      if (k.toLowerCase() === "retry-after") {
        if (typeof v === "string") return v;
        if (typeof v === "number") return String(v);
      }
    }
    return null;
  };

  if (typeof error === "object") {
    const obj = error as {
      headers?: unknown;
      response?: { headers?: unknown };
      cause?: unknown;
    };
    const headerVal =
      extractHeader(obj.headers) ?? extractHeader(obj.response?.headers);
    if (headerVal) {
      const numeric = Number(headerVal.trim());
      if (Number.isFinite(numeric) && numeric > 0) {
        return Math.max(1, Math.min(3600, Math.ceil(numeric)));
      }
    }
    if (obj.cause && obj.cause !== error) {
      const nested = parseRetryAfterSeconds(obj.cause);
      if (nested !== null) return nested;
    }
  }

  let message = "";
  if (typeof error === "string") {
    message = error;
  } else if (error instanceof Error) {
    message = error.message;
  } else {
    try {
      message = JSON.stringify(error);
    } catch {
      message = String(error);
    }
  }

  const match = message.match(
    /(?:try again|retry(?:\s+after)?)\s*(?:in|:)?\s*(\d+(?:\.\d+)?)\s*(ms|s|sec(?:onds?)?|m|min(?:utes?)?)\b/i,
  );
  if (!match) return null;

  const value = Number.parseFloat(match[1]!);
  const unit = match[2]!.toLowerCase();
  if (!Number.isFinite(value) || value <= 0) return null;

  let seconds = value;
  if (unit === "ms") {
    seconds = value / 1000;
  } else if (unit.startsWith("m")) {
    seconds = value * 60;
  }

  return Math.max(1, Math.min(3600, Math.ceil(seconds)));
}

/**
 * Computes appropriate cooldown TTL in seconds based on HTTP status and error details.
 */
export function calculateCooldownSeconds(
  provider: string,
  statusCode: number,
  error: unknown,
): number {
  if (statusCode === 429) {
    const parsedRetryAfter = parseRetryAfterSeconds(error);
    if (parsedRetryAfter !== null) {
      return parsedRetryAfter;
    }
    if (isDailyQuotaError(error)) {
      // Daily quota exhaustion:
      // Gemini resets at midnight America/Los_Angeles
      if (provider === "gemini") {
        return getSecondsUntilMidnightLA();
      }
      // Other providers: 3600 seconds (1 hour)
      return 3600;
    }
    // Per-minute rate limit: 60 seconds
    return 60;
  }

  if (statusCode === 503) {
    return parseRetryAfterSeconds(error) ?? 60;
  }

  // Auth / billing errors (401 invalid key, 402 subscription/billing gate, 403 forbidden)
  // should rotate the provider/model out cleanly instead of failing repeatedly on every turn.
  if (statusCode === 401 || statusCode === 402 || statusCode === 403) {
    return 3600;
  }

  return 0;
}

export function getCooldownKey(provider: string, model: string): string {
  return `cooldown:${provider}:${model}`;
}

export function getCurrentDeployId(): string {
  const raw =
    process.env.VERCEL_DEPLOYMENT_ID ||
    process.env.VERCEL_GIT_COMMIT_SHA ||
    "local";
  return raw.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 16) || "local";
}

export function getSchemaBreakerKey(
  provider: string,
  model: string,
  toolSetHash: string,
  deployId: string = getCurrentDeployId(),
): string {
  return `cooldown:schema:${deployId}:${provider}:${model}:${toolSetHash || "none"}`;
}

export function isLocallySchemaBreakerActive(
  provider: string,
  model: string,
  toolSetHash: string,
  deployId?: string,
): boolean {
  const key = getSchemaBreakerKey(provider, model, toolSetHash, deployId);
  const local = localCooldownMap.get(key);
  if (!local) return false;
  if (Date.now() >= local.expiresAt) {
    localCooldownMap.delete(key);
    return false;
  }
  return true;
}

export async function isSchemaBreakerActive(
  provider: string,
  model: string,
  toolSetHash: string,
  deployId?: string,
): Promise<boolean> {
  const key = getSchemaBreakerKey(provider, model, toolSetHash, deployId);
  if (isLocallySchemaBreakerActive(provider, model, toolSetHash, deployId)) {
    return true;
  }
  const redis = await getRedisClient();
  if (redis) {
    try {
      const active = await redis.get(key);
      return Boolean(active);
    } catch {
      // fall through
    }
  }
  return false;
}

export async function setSchemaBreaker(
  provider: string,
  model: string,
  toolSetHash: string,
  durationSeconds: number = SCHEMA_BREAKER_TTL_SECONDS,
  deployId?: string,
): Promise<void> {
  if (durationSeconds <= 0) return;
  const key = getSchemaBreakerKey(provider, model, toolSetHash, deployId);
  localCooldownMap.set(key, {
    expiresAt: Date.now() + durationSeconds * 1000,
  });
  const redis = await getRedisClient();
  if (redis) {
    try {
      await redis.set(key, "1", { ex: durationSeconds });
    } catch {
      // Non-fatal if Redis write fails
    }
  }
}

export async function clearSchemaBreaker(
  provider: string,
  model: string,
  toolSetHash: string,
  deployId?: string,
): Promise<void> {
  const key = getSchemaBreakerKey(provider, model, toolSetHash, deployId);
  localCooldownMap.delete(key);
  const redis = await getRedisClient();
  if (redis) {
    try {
      await redis.del(key);
    } catch {
      // Non-fatal
    }
  }
}

/**
 * Returns remaining cooldown seconds (from local map or Redis TTL) for diagnostics & /admin/usage.
 */
export async function getCooldownRemainingSeconds(
  provider: string,
  model: string,
): Promise<number> {
  const key = getCooldownKey(provider, model);
  const local = localCooldownMap.get(key);
  let localRemaining = 0;
  if (local) {
    const diff = Math.ceil((local.expiresAt - Date.now()) / 1000);
    if (diff > 0) {
      localRemaining = diff;
    } else {
      localCooldownMap.delete(key);
    }
  }

  const redis = await getRedisClient();
  if (redis) {
    try {
      const val = await redis.get(key);
      if (val) {
        const ttl = await redis.ttl(key).catch(() => 60);
        return Math.max(
          localRemaining,
          typeof ttl === "number" && ttl > 0 ? ttl : 60,
        );
      }
    } catch {
      // ignore
    }
  }
  return localRemaining;
}

/**
 * Batch-fetches remaining cooldown seconds for multiple provider/model pairs
 * using a single `mget` plus conditional `ttl` lookups only for active keys.
 */
export async function getCooldownRemainingSecondsBatch(
  items: ReadonlyArray<{ provider: string; model: string }>,
): Promise<number[]> {
  if (items.length === 0) return [];
  const now = Date.now();
  const keys = items.map((i) => getCooldownKey(i.provider, i.model));
  const results = keys.map((key) => {
    const local = localCooldownMap.get(key);
    if (!local) return 0;
    const diff = Math.ceil((local.expiresAt - now) / 1000);
    if (diff > 0) return diff;
    localCooldownMap.delete(key);
    return 0;
  });

  const redis = await getRedisClient();
  if (!redis) return results;

  try {
    const values = await redis.mget<unknown[]>(...keys);
    await Promise.all(
      keys.map(async (key, idx) => {
        if (!values[idx]) return;
        const ttl = await redis.ttl(key).catch(() => 60);
        const ttlSecs = typeof ttl === "number" && ttl > 0 ? ttl : 60;
        results[idx] = Math.max(results[idx] ?? 0, ttlSecs);
      }),
    );
  } catch {
    // Non-fatal fallback to local results
  }

  return results;
}

/** @internal test hook to clear local cooldown and schema breaker map */
export function clearLocalCooldownsForTests(): void {
  localCooldownMap.clear();
}

/**
 * Checks only the process-local cooldown map (zero Redis/DB I/O).
 */
export function isLocallyCoolingDown(provider: string, model: string): boolean {
  const key = getCooldownKey(provider, model);
  const local = localCooldownMap.get(key);
  if (!local) return false;

  if (Date.now() >= local.expiresAt) {
    localCooldownMap.delete(key);
    return false;
  }

  return true;
}

/**
 * Checks whether a provider and model combination is currently cooling down.
 */
export async function isCoolingDown(
  provider: string,
  model: string,
): Promise<boolean> {
  const key = getCooldownKey(provider, model);
  const redis = await getRedisClient();

  if (redis) {
    try {
      const active = await redis.get(key);
      return Boolean(active);
    } catch (err) {
      console.warn(
        `[JARVIS CircuitBreaker] Redis error checking key ${key}, falling back to local map:`,
        err,
      );
    }
  }

  return isLocallyCoolingDown(provider, model);
}

/**
 * Sets a cooldown on a provider and model for durationSeconds.
 */
export async function setCooldown(
  provider: string,
  model: string,
  durationSeconds: number,
): Promise<void> {
  if (durationSeconds <= 0) return;

  const key = getCooldownKey(provider, model);
  const redis = await getRedisClient();

  // Always set in local map as fast local cache
  localCooldownMap.set(key, {
    expiresAt: Date.now() + durationSeconds * 1000,
  });

  const startTime = performance.now();

  if (redis) {
    try {
      await redis.set(key, "1", { ex: durationSeconds });
      recordApiUsage({
        surface: "redis",
        operation: "cooldown_set",
        backend: "redis",
        provider: "upstash",
        model: key,
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: 200,
      });
    } catch (err) {
      console.warn(
        `[JARVIS CircuitBreaker] Redis error setting key ${key}:`,
        err,
      );
      recordApiUsage({
        surface: "redis",
        operation: "cooldown_set",
        backend: "memory",
        provider: "upstash",
        model: key,
        latencyMs: Math.round(performance.now() - startTime),
        statusCode: 503,
        errorMessage: "REDIS_ERROR",
      });
    }
  } else {
    recordApiUsage({
      surface: "redis",
      operation: "cooldown_set",
      backend: "memory",
      provider: "upstash",
      model: key,
      latencyMs: Math.round(performance.now() - startTime),
      statusCode: 200,
      errorMessage: "memory_fallback",
    });
  }
}

/**
 * Clears an active cooldown key from both the local map and Upstash Redis.
 */
export async function clearCooldown(
  provider: string,
  model: string,
): Promise<void> {
  const key = getCooldownKey(provider, model);
  localCooldownMap.delete(key);

  const redis = await getRedisClient();
  if (redis) {
    try {
      await redis.del(key);
    } catch {
      // Non-fatal if Redis cleanup fails
    }
  }
}

/**
 * Clears all active cooldown entries for a provider (used after updating/clearing API keys).
 */
export async function clearProviderCooldowns(provider: string): Promise<void> {
  const prefix = `cooldown:${provider}:`;
  for (const key of Array.from(localCooldownMap.keys())) {
    if (key.startsWith(prefix)) {
      localCooldownMap.delete(key);
    }
  }

  const redis = await getRedisClient();
  if (redis) {
    try {
      const keys = await redis.keys(`${prefix}*`);
      if (Array.isArray(keys) && keys.length > 0) {
        await Promise.all(keys.map((k) => redis.del(k).catch(() => {})));
      }
    } catch {
      // Non-fatal if Redis cleanup fails
    }
  }
}
