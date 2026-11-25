/**
 * @file qstash-verify.ts
 * @description Verifies Upstash QStash signed HTTP requests for /api/cron/jarvis.
 *
 * @responsibilities
 * - Resolve current and next signing keys from encrypted DB with env fallback.
 * - Verify the Upstash-Signature JWT against the raw request body and canonical URL.
 *
 * @dependencies
 * - @upstash/qstash: Receiver
 * - src/server/jarvis/provider-secret-service.ts
 *
 * @usedBy
 * - src/app/api/cron/jarvis/route.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { Receiver } from "@upstash/qstash";
import { resolveQStashSigningKeys } from "./provider-secret-service";

/**
 * Returns true when the request carries a valid QStash signature for the given URL and body.
 */
export async function verifyQStashCronRequest(options: {
  body: string;
  signature: string;
  url: string;
}): Promise<boolean> {
  const { current, next } = await resolveQStashSigningKeys();
  if (!current || !next) return false;

  const receiver = new Receiver({
    currentSigningKey: current,
    nextSigningKey: next,
  });

  try {
    return await receiver.verify({
      body: options.body,
      signature: options.signature,
      url: options.url,
    });
  } catch {
    return false;
  }
}
