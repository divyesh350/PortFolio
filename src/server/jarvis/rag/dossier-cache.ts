/**
 * @file dossier-cache.ts
 * @description Singapore Upstash Redis hot cache (`jarvis:hot:dossier:v1`, 1800s TTL),
 *              Neon TrainingArtifact DB fallback, prompt-prefix formatter, and external
 *              export financial sanitizer for the compiled Living Master Dossier.
 *
 * @responsibilities
 * - Read compiled `jarvis-master-dossier.md` from `jarvis:hot:dossier:v1` with Postgres fallback & backfill.
 * - Set / invalidate `jarvis:hot:dossier:v1` on every Living Self-Training compilation.
 * - Strip raw rupee, paise, INR, LPA, salary, and loan figures cleanly for external export.
 * - Format stable `[COMPILED MASTER DOSSIER]` prompt prefix blocks for high-context agents.
 *
 * @dependencies
 * - @/server/db/prisma: getPrisma
 * - ../circuit-breaker: getUpstashRedisClient
 *
 * @usedBy
 * - src/server/jarvis/rag/training-compiler.ts
 * - src/server/jarvis/graph/agents/strategy-agent.ts
 * - src/server/jarvis/graph/agents/brain-agent.ts
 * - src/server/jarvis/voice/interview-service.ts
 * - src/server/jarvis/jobs/job-scout.ts
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/app/api/admin/brain/training/download/route.ts
 *
 * @author Divyesh
 * @created 2026-11-28
 */

import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "../circuit-breaker";

export const JARVIS_HOT_DOSSIER_KEY = "jarvis:hot:dossier:v1";
export const JARVIS_HOT_DOSSIER_TTL_SECONDS = 1800;

export interface DossierCacheRedisClient {
  get<TData = unknown>(key: string): Promise<TData | null>;
  set(key: string, value: unknown, opts?: { ex: number }): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export interface DossierCacheDeps {
  redis?: DossierCacheRedisClient | null;
  loadFromDbFn?: () => Promise<string | null>;
}

async function resolveDossierRedis(
  override?: DossierCacheRedisClient | null,
): Promise<DossierCacheRedisClient | null> {
  if (override !== undefined) return override;
  if (
    (process.env.NODE_ENV === "test" || process.env.NODE_TEST_CONTEXT) &&
    !process.env.UPSTASH_REDIS_REST_URL
  ) {
    return null;
  }
  return (await getUpstashRedisClient().catch(
    () => null,
  )) as DossierCacheRedisClient | null;
}

async function fetchLatestDossierFromDb(): Promise<string | null> {
  try {
    const prisma = getPrisma();
    const row = await prisma.trainingArtifact.findFirst({
      where: { isLatest: true },
      orderBy: { version: "desc" },
      select: { dossierText: true },
    });
    if (row?.dossierText?.trim()) {
      return row.dossierText;
    }
    const fallback = await prisma.trainingArtifact.findFirst({
      orderBy: { version: "desc" },
      select: { dossierText: true },
    });
    return fallback?.dossierText?.trim() ? fallback.dossierText : null;
  } catch {
    return null;
  }
}

/**
 * Loads the latest compiled `jarvis-master-dossier.md` from Singapore Redis
 * (`jarvis:hot:dossier:v1`), falling back to `TrainingArtifact` in Neon Postgres
 * and backfilling Redis (`1800s` TTL) on cache miss.
 */
export async function getCachedMasterDossier(
  deps?: DossierCacheDeps,
): Promise<string | null> {
  const redis = await resolveDossierRedis(deps?.redis);

  if (redis) {
    try {
      const cached = await redis.get<string>(JARVIS_HOT_DOSSIER_KEY);
      if (typeof cached === "string" && cached.trim()) {
        return cached;
      }
    } catch {
      // Fail open to Neon DB fallback
    }
  }

  const fromDb = deps?.loadFromDbFn
    ? await deps.loadFromDbFn().catch(() => null)
    : await fetchLatestDossierFromDb();

  if (!fromDb || !fromDb.trim()) {
    return null;
  }

  if (redis) {
    await redis
      .set(JARVIS_HOT_DOSSIER_KEY, fromDb, {
        ex: JARVIS_HOT_DOSSIER_TTL_SECONDS,
      })
      .catch(() => {});
  }

  return fromDb;
}

/**
 * Writes the freshly compiled master dossier into Singapore Redis (`1800s` TTL).
 */
export async function setCachedMasterDossier(
  dossierText: string,
  deps?: Pick<DossierCacheDeps, "redis">,
): Promise<void> {
  const trimmed = dossierText.trim();
  if (!trimmed) return;
  const redis = await resolveDossierRedis(deps?.redis);
  if (!redis) return;
  await redis
    .set(JARVIS_HOT_DOSSIER_KEY, trimmed, {
      ex: JARVIS_HOT_DOSSIER_TTL_SECONDS,
    })
    .catch(() => {});
}

/**
 * Evicts `jarvis:hot:dossier:v1` from Singapore Redis.
 */
export async function invalidateMasterDossierCache(
  deps?: Pick<DossierCacheDeps, "redis">,
): Promise<void> {
  const redis = await resolveDossierRedis(deps?.redis);
  if (!redis) return;
  await redis.del(JARVIS_HOT_DOSSIER_KEY).catch(() => {});
}

/**
 * Strips raw rupee, paise, INR, LPA, salary, and loan figures on-the-fly before
 * exporting the dossier or training datasets into external AI tools.
 */
export function sanitizeDossierForExternalExport(rawText: string): string {
  if (!rawText) return "";

  let cleaned = rawText
    // ₹ amounts (e.g. ₹12,50,000, ₹4.5 Lakh, ₹850)
    .replace(
      /₹\s?[\d,]+(?:\.\d+)?\s*(?:lakhs?|lakh|crores?|cr|lpa|k|L|Cr)?/gi,
      "[REDACTED_INR]",
    )
    // INR amounts (e.g. INR 12,00,000, INR 18 LPA)
    .replace(
      /\bINR\s*[\d,]+(?:\.\d+)?\s*(?:lakhs?|lakh|crores?|cr|lpa|k|L|Cr)?\b/gi,
      "[REDACTED_INR]",
    )
    // Rs. / Rs amounts
    .replace(
      /\bRs\.?\s*[\d,]+(?:\.\d+)?\s*(?:lakhs?|lakh|crores?|cr|lpa|k|L|Cr)?\b/gi,
      "[REDACTED_INR]",
    )
    // Explicit paise counts (e.g. 125000000 paise)
    .replace(/\b[\d,]+(?:\.\d+)?\s*paise\b/gi, "[REDACTED_PAISE]")
    // Bare LPA figures (e.g. 24 LPA, 18.5 lpa)
    .replace(/\b[\d,]+(?:\.\d+)?\s*LPA\b/gi, "[REDACTED_COMP]")
    // Contextual bare numbers after financial keywords
    .replace(
      /\b(salary|ctc|compensation|package|base pay|loan|emi|debt|principal|remaining balance|monthly spend|budget|net worth)\b(\s*(?:is|of|at|around|approx\.?|[:=–—-])\s*)[\d,]+(?:\.\d+)?\s*(?:lakhs?|lakh|crores?|cr|lpa|k)?\b/gi,
      (_match, label: string, sep: string) => `${label}${sep}[REDACTED_AMOUNT]`,
    );

  // Collapse repeated adjacent placeholders if punctuation overlapped
  cleaned = cleaned.replace(
    /\[REDACTED_INR\]\s*\[REDACTED_INR\]/g,
    "[REDACTED_INR]",
  );
  return cleaned;
}

/**
 * Formats the compiled dossier as a stable prompt prefix block for Gemini 4
 * Implicit Context Caching.
 */
export function formatCompiledDossierPromptBlock(
  dossierText: string | null | undefined,
  maxChars = 10_000,
): string {
  const trimmed = dossierText?.trim();
  if (!trimmed) return "";
  return `[COMPILED MASTER DOSSIER]\n${trimmed.slice(0, maxChars)}\n[/COMPILED MASTER DOSSIER]`;
}
