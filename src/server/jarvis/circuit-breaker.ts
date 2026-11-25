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
let redisClient: Redis | null = null;
let redisClientCacheKey: string | null = null;
let loggedMissingUpstash = false;

export async function getUpstashRedisClient(): Promise<Redis | null> {
  const { url, token } = await resolveUpstashRedisRestConfig();

  if (url && token) {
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
 * Computes appropriate cooldown TTL in seconds based on HTTP status and error details.
 */
export function calculateCooldownSeconds(
  provider: string,
  statusCode: number,
  error: unknown,
): number {
  if (statusCode === 429) {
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
    // Service Unavailable / temporary outage: 60 seconds
    return 60;
  }

  return 0;
}

export function getCooldownKey(provider: string, model: string): string {
  return `cooldown:${provider}:${model}`;
}

/**
 * Checks whether a provider and model combination is currently cooling down.
 */
export async function isCoolingDown(
  provider: string,
  model: string,
): Promise<boolean> {
  const startTime = performance.now();
  const key = getCooldownKey(provider, model);
  const redis = await getRedisClient();

  if (redis) {
    try {
      const active = await redis.get(key);
      const latencyMs = Math.round(performance.now() - startTime);
      recordApiUsage({
        surface: "redis",
        operation: "cooldown_check",
        backend: "redis",
        provider: "upstash",
        model: key,
        latencyMs,
        statusCode: 200,
      });
      return Boolean(active);
    } catch (err) {
      console.warn(
        `[JARVIS CircuitBreaker] Redis error checking key ${key}, falling back to local map:`,
        err,
      );
      recordApiUsage({
        surface: "redis",
        operation: "cooldown_check",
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
      operation: "cooldown_check",
      backend: "memory",
      provider: "upstash",
      model: key,
      latencyMs: Math.round(performance.now() - startTime),
      statusCode: 200,
      errorMessage: "memory_fallback",
    });
  }

  const local = localCooldownMap.get(key);
  if (!local) return false;

  if (Date.now() >= local.expiresAt) {
    localCooldownMap.delete(key);
    return false;
  }

  return true;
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
