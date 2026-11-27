/**
 * @file runner-token-service.ts
 * @description Encrypted storage & constant-time Bearer verification for the MacBook
 *              local Stagehand Job Runner token (`JOB_RUNNER_TOKEN`).
 *              Isolated cleanly from LLM turn hot-cache types so existing `CachedProviderKeys`
 *              contracts stay unchanged.
 *
 * @responsibilities
 * - Encrypt & store a freshly generated `jvr_...` runner token in `ProviderSecret` (`provider = "job_runner_token"`).
 * - Support fallback to `process.env.JOB_RUNNER_TOKEN`.
 * - Verify inbound `Authorization: Bearer <token>` headers using `crypto.timingSafeEqual`.
 *
 * @dependencies
 * - node:crypto: randomBytes, timingSafeEqual
 * - @/server/crypto/provider-encryption: decryptSecret, encryptSecret
 * - @/server/db/prisma: getPrisma
 *
 * @usedBy
 * - src/app/api/jarvis/jobs/runner/queue/route.ts
 * - src/app/api/jarvis/jobs/runner/[id]/report/route.ts
 * - src/app/api/admin/settings/runner-token/route.ts
 * - src/server/actions/settings.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-27
 */

import { randomBytes, timingSafeEqual } from "node:crypto";
import {
  decryptSecret,
  encryptSecret,
} from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";

export const JOB_RUNNER_PROVIDER_KEY = "job_runner_token";

export interface JobRunnerTokenStatus {
  source: "database" | "env" | "missing";
  lastFour: string | null;
  updatedAt: Date | null;
}

export async function resolveJobRunnerToken(
  prismaOverride?: unknown,
): Promise<{ token: string | null; source: "database" | "env" | "missing" }> {
  try {
    const prisma = (prismaOverride ?? getPrisma()) as {
      providerSecret?: {
        findUnique(args: { where: { provider: string } }): Promise<{
          ciphertext: string;
          iv: string;
          authTag: string;
          updatedAt: Date;
        } | null>;
      };
    };

    if (prisma?.providerSecret?.findUnique) {
      const row = await prisma.providerSecret.findUnique({
        where: { provider: JOB_RUNNER_PROVIDER_KEY },
      });
      if (row?.ciphertext && row?.iv && row?.authTag) {
        const plain = decryptSecret({
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.authTag,
        }).trim();
        if (plain) {
          return { token: plain, source: "database" };
        }
      }
    }
  } catch {
    // Fall back cleanly to env var
  }

  const envToken = process.env.JOB_RUNNER_TOKEN?.trim();
  if (envToken) {
    return { token: envToken, source: "env" };
  }

  return { token: null, source: "missing" };
}

export async function getJobRunnerTokenStatus(): Promise<JobRunnerTokenStatus> {
  try {
    const prisma = getPrisma();
    const row = await prisma.providerSecret.findUnique({
      where: { provider: JOB_RUNNER_PROVIDER_KEY },
      select: { lastFour: true, updatedAt: true },
    });
    if (row) {
      return {
        source: "database",
        lastFour: row.lastFour,
        updatedAt: row.updatedAt,
      };
    }
  } catch {
    // Check env fallback
  }

  const envToken = process.env.JOB_RUNNER_TOKEN?.trim();
  if (envToken) {
    return {
      source: "env",
      lastFour: envToken.slice(-4),
      updatedAt: null,
    };
  }

  return {
    source: "missing",
    lastFour: null,
    updatedAt: null,
  };
}

export async function generateAndSaveJobRunnerToken(): Promise<{
  token: string;
  lastFour: string;
  updatedAt: Date;
}> {
  const token = `jvr_${randomBytes(24).toString("hex")}`;
  const encrypted = encryptSecret(token);
  const lastFour = token.slice(-4);
  const prisma = getPrisma();

  const saved = await prisma.providerSecret.upsert({
    where: { provider: JOB_RUNNER_PROVIDER_KEY },
    update: {
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour,
    },
    create: {
      provider: JOB_RUNNER_PROVIDER_KEY,
      ciphertext: encrypted.ciphertext,
      iv: encrypted.iv,
      authTag: encrypted.authTag,
      lastFour,
    },
  });

  return {
    token,
    lastFour: saved.lastFour,
    updatedAt: saved.updatedAt,
  };
}

export async function revokeJobRunnerToken(): Promise<void> {
  const prisma = getPrisma();
  await prisma.providerSecret
    .delete({ where: { provider: JOB_RUNNER_PROVIDER_KEY } })
    .catch(() => {});
}

export function constantTimeBearerMatch(
  authHeader: string | null | undefined,
  expectedToken: string | null | undefined,
): boolean {
  if (!authHeader || !expectedToken) return false;
  const trimmedExpected = expectedToken.trim();
  if (!trimmedExpected) return false;

  const prefix = "Bearer ";
  if (!authHeader.startsWith(prefix)) return false;
  const candidate = authHeader.slice(prefix.length).trim();
  if (!candidate) return false;

  const a = Buffer.from(candidate, "utf8");
  const b = Buffer.from(trimmedExpected, "utf8");
  if (a.length !== b.length) return false;
  return timingSafeEqual(a, b);
}

export async function verifyJobRunnerBearerToken(
  authHeader: string | null | undefined,
  prismaOverride?: unknown,
): Promise<boolean> {
  const resolved = await resolveJobRunnerToken(prismaOverride);
  return constantTimeBearerMatch(authHeader, resolved.token);
}
