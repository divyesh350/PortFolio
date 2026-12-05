/**
 * @file timing-safe.ts
 * @description Constant-time secret and Bearer token verification helpers using
 *              SHA-256 fixed-digest `crypto.timingSafeEqual` so neither byte values
 *              nor secret lengths leak over network timing channels.
 *
 * @responsibilities
 * - Compare secret strings in constant time via SHA-256 digest equality.
 * - Extract and verify `Authorization: Bearer <token>` headers safely.
 *
 * @dependencies
 * - node:crypto: createHash, timingSafeEqual
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 * - src/server/jarvis/jobs/runner-token-service.ts
 * - src/server/jarvis/telegram-webhook.ts
 *
 * @author Divyesh
 * @created 2026-12-04
 */

import { createHash, timingSafeEqual } from "node:crypto";

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Compares two secrets in constant time without leaking length via short-circuiting.
 */
export function verifyConstantTimeSecret(
  provided: string | null | undefined,
  expected: string | null | undefined,
): boolean {
  const a = provided?.trim();
  const b = expected?.trim();
  if (!a || !b) {
    return false;
  }
  return timingSafeEqual(sha256Digest(a), sha256Digest(b));
}

/**
 * Extracts and verifies a `Bearer <token>` Authorization header against an expected secret.
 */
export function verifyBearerSecret(
  authHeader: string | null | undefined,
  expectedSecret: string | null | undefined,
): boolean {
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return false;
  }
  const token = authHeader.slice(7).trim();
  return verifyConstantTimeSecret(token, expectedSecret);
}
