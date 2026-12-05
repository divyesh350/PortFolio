/**
 * @file rate-limit.ts
 * @description Distributed Upstash Redis rate limiter with automatic in-memory fallback
 *              for tests and offline local development. Protects authentication and public
 *              endpoints across stateless Vercel serverless isolates.
 *
 * @responsibilities
 * - Enforce fixed-window request quotas using Upstash Redis `INCR` + `PEXPIRE` when available.
 * - Fall back cleanly to a bounded in-memory sliding store when Redis is unconfigured.
 *
 * @dependencies
 * - @/server/jarvis/circuit-breaker: getUpstashRedisClient
 *
 * @usedBy
 * - src/app/api/admin/auth/login/route.ts
 * - src/server/actions/auth.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-24
 */

import { getUpstashRedisClient } from "@/server/jarvis/circuit-breaker";

interface RateLimitEntry {
  count: number;
  resetAt: number;
}

const MAX_LOCAL_KEYS = 2_000;
const store = new Map<string, RateLimitEntry>();

export interface RateLimitResult {
  allowed: boolean;
  remaining: number;
  resetAt: number;
}

function pruneExpiredLocalEntries(now: number): void {
  if (store.size < MAX_LOCAL_KEYS) return;
  for (const [k, entry] of store.entries()) {
    if (entry.resetAt <= now) {
      store.delete(k);
    }
  }
  if (store.size >= MAX_LOCAL_KEYS) {
    store.clear();
  }
}

export function checkRateLimit(
  key: string,
  limit = 5,
  windowMs = 15 * 60 * 1000,
): RateLimitResult {
  const now = Date.now();
  pruneExpiredLocalEntries(now);
  const entry = store.get(key);

  if (!entry || entry.resetAt <= now) {
    const resetAt = now + windowMs;
    store.set(key, { count: 1, resetAt });
    return { allowed: true, remaining: limit - 1, resetAt };
  }

  if (entry.count >= limit) {
    return { allowed: false, remaining: 0, resetAt: entry.resetAt };
  }

  entry.count += 1;
  store.set(key, entry);

  return {
    allowed: true,
    remaining: Math.max(0, limit - entry.count),
    resetAt: entry.resetAt,
  };
}

/**
 * Distributed fixed-window rate limiter backed by Upstash Redis across Vercel isolates,
 * seamlessly falling back to `checkRateLimit()` when Redis is unconfigured.
 */
export async function checkDistributedRateLimit(
  key: string,
  limit = 5,
  windowMs = 15 * 60 * 1000,
): Promise<RateLimitResult> {
  const redis = await getUpstashRedisClient().catch(() => null);
  if (!redis) {
    return checkRateLimit(key, limit, windowMs);
  }

  try {
    const redisKey = `jarvis:ratelimit:${key}`;
    const count = await redis.incr(redisKey);
    const ttlSeconds = Math.max(1, Math.ceil(windowMs / 1000));
    if (count === 1) {
      await redis.expire(redisKey, ttlSeconds);
    }
    return {
      allowed: count <= limit,
      remaining: Math.max(0, limit - count),
      resetAt: Date.now() + windowMs,
    };
  } catch {
    return checkRateLimit(key, limit, windowMs);
  }
}
