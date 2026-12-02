/**
 * @file entity-resolver.ts
 * @description 3-step fuzzy entity resolution (`resolveEntityByFuzzyTitle`) and Redis
 *              multi-turn slot disambiguation (`jarvis:pending-slot:<channel>`) for JARVIS v8.
 *              Prevents duplicate Task, WorkspaceProject, LifeGoal, and HabitDefinition writes
 *              when the user supplies partial or informal titles.
 *
 * @responsibilities
 * - Normalize titles and strip domain stop words ("my", "the", "task", "project", "habit", "goal").
 * - Score candidates via padded character trigram similarity (pg_trgm-equivalent) + token-subset overlap,
 *   with optional live PostgreSQL `pg_trgm` `similarity()` enrichment.
 * - Apply strict match thresholds: auto-bind (`>= 0.62`, gap `>= 0.15`), disambiguate (`2+ >= 0.50`
 *   within `0.15`), or return `"none"` (`< 0.50`).
 * - Persist, retrieve, match, and clear `PendingActionContext` in Redis (`jarvis:pending-slot:<channel>`, 600s TTL).
 *
 * @dependencies
 * - src/server/jarvis/circuit-breaker: getUpstashRedisClient
 * - src/server/jarvis/graph/state: JarvisChannel
 * - src/server/jarvis/hot-cache: HotCacheRedisClient
 *
 * @usedBy
 * - src/server/jarvis/tool-orchestrator.ts
 * - src/server/jarvis/chat-service.ts
 * - tests/jarvis-v8-m1.test.ts
 *
 * @author Divyesh
 * @created 2026-12-01
 */

import { getUpstashRedisClient } from "../circuit-breaker";
import type { JarvisChannel } from "../graph/state";
import type { HotCacheRedisClient } from "../hot-cache";

export type EntityDomain = "task" | "project" | "goal" | "habit";

export const PENDING_SLOT_TTL_SECONDS = 600;
export const STRONG_MATCH_THRESHOLD = 0.62;
export const AMBIGUOUS_MATCH_THRESHOLD = 0.5;
export const MATCH_MARGIN_THRESHOLD = 0.15;

export interface EntityCandidateInput {
  id: string;
  title: string;
  status?: string | null;
  parentTitle?: string | null;
}

export interface ScoredEntityCandidate extends EntityCandidateInput {
  score: number;
}

export interface EntityResolutionResult {
  status: "matched" | "ambiguous" | "none";
  normalizedQuery: string;
  matched: ScoredEntityCandidate | null;
  candidates: ScoredEntityCandidate[];
}

export interface PendingActionCandidate {
  id: string;
  title: string;
  status?: string | null;
  parentTitle?: string | null;
}

export interface PendingActionContext {
  toolName: string;
  domain: EntityDomain;
  partialArgs: Record<string, unknown>;
  candidateIds: string[];
  candidates: PendingActionCandidate[];
  createdAt: string;
}

const STOP_WORDS = new Set([
  "my",
  "the",
  "a",
  "an",
  "this",
  "that",
  "task",
  "tasks",
  "todo",
  "todos",
  "project",
  "projects",
  "habit",
  "habits",
  "goal",
  "goals",
  "for",
  "to",
  "on",
  "in",
  "of",
  "with",
]);

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

/**
 * Normalizes a title/query into clean lowercase alphanumeric tokens separated by single spaces.
 */
export function normalizeEntityText(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/['"`]/g, "")
    .replace(/[^a-z0-9]+/g, " ")
    .trim()
    .replace(/\s+/g, " ");
}

/**
 * Strips common domain filler words ("my", "the", "task", "project", "habit", "goal")
 * unless stripping would leave the string empty.
 */
export function stripEntityStopWords(normalized: string): string {
  const tokens = normalized.split(" ").filter(Boolean);
  if (tokens.length === 0) return "";
  const filtered = tokens.filter((t) => !STOP_WORDS.has(t));
  return (filtered.length > 0 ? filtered : tokens).join(" ");
}

function buildPaddedTrigrams(text: string): Map<string, number> {
  const padded = `  ${text} `;
  const counts = new Map<string, number>();
  if (padded.length < 3) return counts;
  for (let i = 0; i <= padded.length - 3; i++) {
    const tri = padded.slice(i, i + 3);
    counts.set(tri, (counts.get(tri) ?? 0) + 1);
  }
  return counts;
}

/**
 * Computes pg_trgm-equivalent character trigram Dice similarity in [0, 1].
 */
export function computeTrigramSimilarity(a: string, b: string): number {
  if (!a || !b) return 0;
  if (a === b) return 1;
  const trisA = buildPaddedTrigrams(a);
  const trisB = buildPaddedTrigrams(b);
  let totalA = 0;
  let totalB = 0;
  let intersection = 0;

  for (const count of trisA.values()) totalA += count;
  for (const count of trisB.values()) totalB += count;
  if (totalA === 0 || totalB === 0) return 0;

  for (const [tri, countA] of trisA.entries()) {
    const countB = trisB.get(tri) ?? 0;
    if (countB > 0) {
      intersection += Math.min(countA, countB);
    }
  }
  return (2 * intersection) / (totalA + totalB);
}

function tokenMatchStrength(qt: string, ct: string): number {
  if (qt === ct) return 1;
  if (
    (qt.length >= 4 && ct.startsWith(qt)) ||
    (ct.length >= 4 && qt.startsWith(ct))
  ) {
    return 0.86;
  }
  const tri = computeTrigramSimilarity(qt, ct);
  return tri >= 0.55 ? tri : 0;
}

/**
 * Computes hybrid similarity score in [0, 1] combining exact/containment checks,
 * padded trigram Dice similarity, and token-subset overlap.
 */
export function computeEntitySimilarity(
  query: string,
  candidateTitle: string,
): number {
  const rawQ = normalizeEntityText(query);
  const rawC = normalizeEntityText(candidateTitle);
  if (!rawQ || !rawC) return 0;
  if (rawQ === rawC) return 1;

  const q = stripEntityStopWords(rawQ);
  const c = stripEntityStopWords(rawC);
  if (!q || !c) return 0;
  if (q === c) return 0.99;

  let containmentScore = 0;
  if (q.length >= 3 && c.includes(q)) {
    containmentScore = 0.78 + 0.18 * (q.length / Math.max(q.length, c.length));
  } else if (c.length >= 4 && q.includes(c)) {
    containmentScore = 0.76 + 0.18 * (c.length / Math.max(q.length, c.length));
  }

  const trigramScore = computeTrigramSimilarity(q, c);
  const qTokens = q.split(" ").filter(Boolean);
  const cTokens = c.split(" ").filter(Boolean);

  let bestSum = 0;
  let matchedCount = 0;
  for (const qt of qTokens) {
    let best = 0;
    for (const ct of cTokens) {
      const s = tokenMatchStrength(qt, ct);
      if (s > best) best = s;
    }
    if (best > 0) matchedCount++;
    bestSum += best;
  }

  const subsetOverlap = qTokens.length > 0 ? bestSum / qTokens.length : 0;
  const denom = qTokens.length + cTokens.length - matchedCount;
  const jaccard = denom > 0 ? bestSum / denom : 0;
  const tokenScore = 0.72 * subsetOverlap + 0.28 * jaccard;

  const blended = 0.45 * trigramScore + 0.55 * tokenScore;
  return Math.min(1, Math.max(containmentScore, blended));
}

/**
 * Resolves a human query against a list of domain entities using fuzzy trigram + token scoring.
 */
export function resolveEntityByFuzzyTitle<T extends EntityCandidateInput>(
  domain: EntityDomain,
  query: string,
  candidates: ReadonlyArray<T>,
  options?: {
    requireConfirmationOnWeakMatch?: boolean;
    pgTrgmScores?: Map<string, number>;
  },
): EntityResolutionResult {
  const cleanQuery = query.trim();
  const normQ = stripEntityStopWords(normalizeEntityText(cleanQuery));
  if (!normQ || candidates.length === 0) {
    return {
      status: "none",
      normalizedQuery: normQ,
      matched: null,
      candidates: [],
    };
  }

  // Exact ID lookup fast path
  const directById = candidates.find(
    (c) => c.id.trim().toLowerCase() === cleanQuery.toLowerCase(),
  );
  if (directById) {
    const hit: ScoredEntityCandidate = { ...directById, score: 1 };
    return {
      status: "matched",
      normalizedQuery: normQ,
      matched: hit,
      candidates: [hit],
    };
  }

  const scored: ScoredEntityCandidate[] = candidates
    .map((c) => {
      const localScore = computeEntitySimilarity(cleanQuery, c.title);
      const pgScore = options?.pgTrgmScores?.get(c.id) ?? 0;
      const score = Math.max(localScore, Math.min(1, pgScore * 0.95));
      return { ...c, score };
    })
    .sort((a, b) => {
      if (Math.abs(b.score - a.score) > 0.0001) return b.score - a.score;
      return a.title.localeCompare(b.title);
    });

  if (scored.length === 0) {
    return {
      status: "none",
      normalizedQuery: normQ,
      matched: null,
      candidates: [],
    };
  }

  // Unique exact normalized match auto-binds cleanly
  const exactMatches = scored.filter((c) => {
    const cNorm = stripEntityStopWords(normalizeEntityText(c.title));
    return (
      normalizeEntityText(c.title) === normalizeEntityText(cleanQuery) ||
      cNorm === normQ
    );
  });
  if (exactMatches.length === 1) {
    return {
      status: "matched",
      normalizedQuery: normQ,
      matched: exactMatches[0]!,
      candidates: scored.slice(0, 5),
    };
  }
  if (exactMatches.length > 1) {
    return {
      status: "ambiguous",
      normalizedQuery: normQ,
      matched: null,
      candidates: exactMatches.slice(0, 5),
    };
  }

  const top = scored[0]!;
  const second = scored[1];

  const nearMatches = scored.filter(
    (c) =>
      c.score >= AMBIGUOUS_MATCH_THRESHOLD &&
      top.score - c.score < MATCH_MARGIN_THRESHOLD,
  );

  if (
    top.score >= STRONG_MATCH_THRESHOLD &&
    (!second ||
      second.score < AMBIGUOUS_MATCH_THRESHOLD ||
      top.score - second.score >= MATCH_MARGIN_THRESHOLD)
  ) {
    return {
      status: "matched",
      normalizedQuery: normQ,
      matched: top,
      candidates: scored.slice(0, 5),
    };
  }

  if (nearMatches.length >= 2) {
    return {
      status: "ambiguous",
      normalizedQuery: normQ,
      matched: null,
      candidates: nearMatches.slice(0, 5),
    };
  }

  if (
    top.score >= AMBIGUOUS_MATCH_THRESHOLD &&
    options?.requireConfirmationOnWeakMatch
  ) {
    return {
      status: "ambiguous",
      normalizedQuery: normQ,
      matched: null,
      candidates: nearMatches.length > 0 ? nearMatches.slice(0, 5) : [top],
    };
  }

  // Unused parameter kept for future domain-specific stop-word tuning
  void domain;
  return {
    status: "none",
    normalizedQuery: normQ,
    matched: null,
    candidates: scored.filter((c) => c.score >= 0.35).slice(0, 5),
  };
}

/**
 * Formats human-only clickable disambiguation option labels (never exposing internal IDs).
 */
export function formatDisambiguationOptions(
  candidates: ReadonlyArray<PendingActionCandidate>,
): string[] {
  const counts = new Map<string, number>();
  for (const c of candidates) {
    const key = c.title.trim().toLowerCase();
    counts.set(key, (counts.get(key) ?? 0) + 1);
  }
  return candidates.slice(0, 5).map((c) => {
    const hasDup = (counts.get(c.title.trim().toLowerCase()) ?? 0) > 1;
    const base =
      hasDup && c.parentTitle
        ? `${c.title} (${c.parentTitle})`
        : c.parentTitle && c.title.length < 36
          ? `${c.title} — ${c.parentTitle}`
          : c.title;
    return base.slice(0, 64);
  });
}

export function getPendingSlotRedisKey(channel: JarvisChannel): string {
  return `jarvis:pending-slot:${channel}`;
}

async function resolveSlotRedis(
  redisOverride?: HotCacheRedisClient | null,
): Promise<HotCacheRedisClient | null> {
  if (redisOverride !== undefined) return redisOverride;
  if (isTestRuntime() && !process.env.UPSTASH_REDIS_REST_URL) {
    return null;
  }
  try {
    return (await getUpstashRedisClient()) as HotCacheRedisClient | null;
  } catch {
    return null;
  }
}

export async function savePendingActionSlot(
  channel: JarvisChannel,
  ctx: PendingActionContext,
  redisOverride?: HotCacheRedisClient | null,
): Promise<boolean> {
  const redis = await resolveSlotRedis(redisOverride);
  if (!redis) return false;
  try {
    await redis.set(getPendingSlotRedisKey(channel), JSON.stringify(ctx), {
      ex: PENDING_SLOT_TTL_SECONDS,
    });
    return true;
  } catch {
    return false;
  }
}

export async function getPendingActionSlot(
  channel: JarvisChannel,
  redisOverride?: HotCacheRedisClient | null,
): Promise<PendingActionContext | null> {
  const redis = await resolveSlotRedis(redisOverride);
  if (!redis) return null;
  try {
    const res = await redis.mget<unknown[]>(getPendingSlotRedisKey(channel));
    const raw = res?.[0];
    if (!raw) return null;
    const parsed =
      typeof raw === "string"
        ? (JSON.parse(raw) as Partial<PendingActionContext>)
        : (raw as Partial<PendingActionContext>);
    if (
      !parsed ||
      typeof parsed.toolName !== "string" ||
      typeof parsed.domain !== "string" ||
      !Array.isArray(parsed.candidates) ||
      parsed.candidates.length === 0
    ) {
      return null;
    }
    return {
      toolName: parsed.toolName,
      domain: parsed.domain as EntityDomain,
      partialArgs:
        parsed.partialArgs && typeof parsed.partialArgs === "object"
          ? parsed.partialArgs
          : {},
      candidateIds: Array.isArray(parsed.candidateIds)
        ? parsed.candidateIds.map(String)
        : parsed.candidates.map((c) => c.id),
      candidates: parsed.candidates,
      createdAt:
        typeof parsed.createdAt === "string"
          ? parsed.createdAt
          : new Date().toISOString(),
    };
  } catch {
    return null;
  }
}

export async function clearPendingActionSlot(
  channel: JarvisChannel,
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  const redis = await resolveSlotRedis(redisOverride);
  if (!redis) return;
  try {
    await redis.del(getPendingSlotRedisKey(channel));
  } catch {
    // Non-fatal
  }
}

/**
 * Matches a user's short disambiguation reply (e.g. "Mezudion", "2", or a clicked option label)
 * against the pending slot candidates.
 */
export function matchPendingSlotCandidate(
  userReply: string,
  slot: PendingActionContext,
): PendingActionCandidate | null {
  const clean = userReply.trim();
  if (!clean || slot.candidates.length === 0) return null;

  // 1-based numeric choice ("1", "2", "#2")
  const numMatch = clean.match(/^#?(\d)$/);
  if (numMatch?.[1]) {
    const idx = Number.parseInt(numMatch[1], 10) - 1;
    if (idx >= 0 && idx < slot.candidates.length) {
      return slot.candidates[idx]!;
    }
  }

  // Strip optional parentTitle suffix added by formatDisambiguationOptions
  const optionLabels = formatDisambiguationOptions(slot.candidates);
  const labelIdx = optionLabels.findIndex(
    (lbl) => lbl.toLowerCase() === clean.toLowerCase(),
  );
  if (labelIdx >= 0) {
    return slot.candidates[labelIdx]!;
  }

  const stripped = clean
    .replace(/\s*[—–-]\s*[^—–-]+$/, "")
    .replace(/\s*\([^)]+\)\s*$/, "")
    .trim();

  const res = resolveEntityByFuzzyTitle(
    slot.domain,
    stripped || clean,
    slot.candidates,
    { requireConfirmationOnWeakMatch: false },
  );
  if (res.status === "matched" && res.matched) {
    return res.matched;
  }

  // Accept strong single lead >= 0.45 when user typed a distinguishing word like "Mezudion"
  const scored = slot.candidates
    .map((c) => ({
      candidate: c,
      score: Math.max(
        computeEntitySimilarity(stripped || clean, c.title),
        c.parentTitle
          ? computeEntitySimilarity(stripped || clean, c.parentTitle) * 0.92
          : 0,
      ),
    }))
    .sort((a, b) => b.score - a.score);

  const top = scored[0];
  const second = scored[1];
  if (
    top &&
    top.score >= 0.45 &&
    (!second || top.score - second.score >= 0.12)
  ) {
    return top.candidate;
  }

  return null;
}
