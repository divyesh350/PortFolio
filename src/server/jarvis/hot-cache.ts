/**
 * @file hot-cache.ts
 * @description Upstash Redis hot cache for JARVIS turn startup context.
 *              Fetches active persona, compact user profile (habits, goals,
 *              schedules, debt paise), and decrypted provider keys in one MGET
 *              and invalidates affected keys on mutations.
 *
 * @responsibilities
 * - Load persona, compact profile JSON, and decrypted provider keys in one MGET.
 * - Backfill only missing slots with a 10-minute TTL without logging secret values.
 * - Provide targeted invalidation helpers for persona, profile, and provider keys.
 * - Support Redis and loader overrides for database-free unit testing.
 *
 * @dependencies
 * - src/server/db/prisma.ts: Prisma client for batch ProviderSecret lookup
 * - src/server/crypto/provider-encryption.ts: AES-256-GCM decryption
 * - src/server/jarvis/circuit-breaker.ts: Shared Upstash Redis client
 * - src/server/jarvis/persona-repository.ts: Active persona fallback
 * - src/server/jarvis/profile-repository.ts: User profile snapshot fallback
 * - src/server/jarvis/finance-repository.ts: Live loan paise computation
 *
 * @usedBy
 * - src/server/jarvis/chat-service.ts
 * - src/server/jarvis/persona-repository.ts
 * - src/server/jarvis/profile-repository.ts
 * - src/server/jarvis/finance-repository.ts
 * - src/server/jarvis/habit-repository.ts
 * - src/server/jarvis/task-repository.ts
 * - src/server/jarvis/proposal-repository.ts
 * - src/server/jarvis/provider-secret-service.ts
 * - src/server/actions/jarvis-phase2.actions.ts
 * - src/server/actions/settings.actions.ts
 *
 * @author Divyesh
 * @created 2026-11-25
 */

import { decryptSecret } from "@/server/crypto/provider-encryption";
import { getPrisma } from "@/server/db/prisma";
import { getUpstashRedisClient } from "./circuit-breaker";
import {
  computeLoanTotalsInTx,
  type FinancePrismaClient,
  type LoanTotalsSnapshot,
} from "./finance-repository";
import { getActivePersona, type PersonaConfigItem } from "./persona-repository";
import {
  getUserProfileSnapshot,
  type HabitDefinitionRecord,
  type LifeGoalRecord,
  type ScheduleWindowRecord,
  type UserProfileSnapshot,
} from "./profile-repository";
import {
  AI_PROVIDERS,
  INTEGRATION_ENV_MAP,
  INTEGRATION_SECRET_KINDS,
  PROVIDER_ENV_MAP,
  type AiProvider,
  type IntegrationSecretKind,
} from "./provider-secret-service";

export const JARVIS_HOT_PERSONA_KEY = "jarvis:hot:persona:v1";
export const JARVIS_HOT_PROFILE_KEY = "jarvis:hot:profile:v1";
export const JARVIS_HOT_KEYS_KEY = "jarvis:hot:keys:v1";
export const HOT_CACHE_TTL_SECONDS = 600;

export type HotCachedKeyName = AiProvider | IntegrationSecretKind;
export type CachedProviderKeys = Record<HotCachedKeyName, string | null>;

const HOT_KEY_NAMES: readonly HotCachedKeyName[] = [
  ...AI_PROVIDERS,
  ...INTEGRATION_SECRET_KINDS,
];

const HOT_KEY_ENV_MAP: Record<HotCachedKeyName, string> = {
  ...PROVIDER_ENV_MAP,
  ...INTEGRATION_ENV_MAP,
};

export interface HotCacheRedisClient {
  mget<TData extends unknown[] = unknown[]>(...keys: string[]): Promise<TData>;
  set(key: string, value: unknown, opts?: { ex: number }): Promise<unknown>;
  del(...keys: string[]): Promise<unknown>;
}

export interface CompactProfileCachePayload {
  goals: LifeGoalRecord[];
  habits: HabitDefinitionRecord[];
  scheduleWindows: ScheduleWindowRecord[];
  isEmpty: boolean;
  missingSlots: string[];
  debtPaidPaise: number;
  debtRemainingPaise: number | null;
  debtPrincipalPaise: number | null;
  percentPaid: number | null;
  loanConfigured: boolean;
}

export interface HotJarvisTurnContext {
  persona: PersonaConfigItem;
  profileSnapshot: UserProfileSnapshot;
  compactProfile: CompactProfileCachePayload;
  providerKeys: CachedProviderKeys;
  cacheStatus: "disabled" | "hit" | "partial" | "miss";
}

export interface LoadHotContextOptions {
  redis?: HotCacheRedisClient | null;
  loadPersona?: () => Promise<PersonaConfigItem>;
  loadProfile?: () => Promise<CompactProfileCachePayload>;
  loadKeys?: () => Promise<CachedProviderKeys>;
}

function isTestRuntime(): boolean {
  return (
    process.env.NODE_ENV === "test" || Boolean(process.env.NODE_TEST_CONTEXT)
  );
}

async function resolveRedisForHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<HotCacheRedisClient | null> {
  if (redisOverride !== undefined) {
    return redisOverride;
  }
  if (isTestRuntime() && !process.env.UPSTASH_REDIS_REST_URL) {
    return null;
  }
  try {
    return (await getUpstashRedisClient()) as HotCacheRedisClient | null;
  } catch {
    return null;
  }
}

function parseJsonValue<T>(raw: unknown): T | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "string") {
    try {
      return JSON.parse(raw) as T;
    } catch {
      return null;
    }
  }
  if (typeof raw === "object") {
    return raw as T;
  }
  return null;
}

function reviveDate(value: unknown): Date {
  if (value instanceof Date) return value;
  if (typeof value === "string" || typeof value === "number") {
    const parsed = new Date(value);
    if (!Number.isNaN(parsed.getTime())) return parsed;
  }
  return new Date(0);
}

function parseCachedPersona(raw: unknown): PersonaConfigItem | null {
  const obj = parseJsonValue<Record<string, unknown>>(raw);
  if (
    !obj ||
    typeof obj.id !== "string" ||
    typeof obj.version !== "number" ||
    typeof obj.systemPrompt !== "string"
  ) {
    return null;
  }

  return {
    id: obj.id,
    version: obj.version,
    systemPrompt: obj.systemPrompt,
    changeSummary:
      typeof obj.changeSummary === "string" ? obj.changeSummary : "",
    isActive: Boolean(obj.isActive),
    createdAt: reviveDate(obj.createdAt),
  };
}

function parseCachedProfile(raw: unknown): CompactProfileCachePayload | null {
  const obj = parseJsonValue<Record<string, unknown>>(raw);
  if (
    !obj ||
    !Array.isArray(obj.goals) ||
    !Array.isArray(obj.habits) ||
    !Array.isArray(obj.scheduleWindows) ||
    typeof obj.debtPaidPaise !== "number"
  ) {
    return null;
  }

  const goals = (obj.goals as Array<Record<string, unknown>>).map((g) => ({
    id: String(g.id ?? ""),
    title: String(g.title ?? ""),
    kind: String(g.kind ?? ""),
    target: typeof g.target === "number" ? g.target : null,
    current: typeof g.current === "number" ? g.current : null,
    unit: typeof g.unit === "string" ? g.unit : null,
    note: typeof g.note === "string" ? g.note : null,
    createdAt: reviveDate(g.createdAt),
    updatedAt: reviveDate(g.updatedAt),
  }));

  const habits = (obj.habits as Array<Record<string, unknown>>).map((h) => ({
    id: String(h.id ?? ""),
    name: String(h.name ?? ""),
    description: typeof h.description === "string" ? h.description : null,
    targetDays: typeof h.targetDays === "number" ? h.targetDays : 7,
    isActive: Boolean(h.isActive),
    sortOrder: typeof h.sortOrder === "number" ? h.sortOrder : 0,
    createdAt: reviveDate(h.createdAt),
    updatedAt: reviveDate(h.updatedAt),
  }));

  const scheduleWindows = (
    obj.scheduleWindows as Array<Record<string, unknown>>
  ).map((w) => ({
    id: String(w.id ?? ""),
    name: String(w.name ?? ""),
    kind: String(w.kind ?? ""),
    weekdays: Array.isArray(w.weekdays) ? w.weekdays.map(String) : [],
    startTime: String(w.startTime ?? ""),
    endTime: typeof w.endTime === "string" ? w.endTime : null,
    isActive: Boolean(w.isActive),
    voiceBriefing:
      typeof w.voiceBriefing === "boolean" ? w.voiceBriefing : undefined,
    createdAt: reviveDate(w.createdAt),
    updatedAt: reviveDate(w.updatedAt),
  }));

  const missingSlots = Array.isArray(obj.missingSlots)
    ? obj.missingSlots.filter((s): s is string => typeof s === "string")
    : [];

  return {
    goals,
    habits,
    scheduleWindows,
    isEmpty: Boolean(obj.isEmpty),
    missingSlots,
    debtPaidPaise: obj.debtPaidPaise,
    debtRemainingPaise:
      typeof obj.debtRemainingPaise === "number"
        ? obj.debtRemainingPaise
        : null,
    debtPrincipalPaise:
      typeof obj.debtPrincipalPaise === "number"
        ? obj.debtPrincipalPaise
        : null,
    percentPaid: typeof obj.percentPaid === "number" ? obj.percentPaid : null,
    loanConfigured: Boolean(obj.loanConfigured),
  };
}

function parseCachedKeys(raw: unknown): CachedProviderKeys | null {
  const obj = parseJsonValue<Record<string, unknown>>(raw);
  if (!obj) return null;

  const result = {} as CachedProviderKeys;
  for (const name of HOT_KEY_NAMES) {
    if (!(name in obj)) {
      return null;
    }
    const val = obj[name];
    if (val !== null && typeof val !== "string") {
      return null;
    }
    result[name] = val;
  }

  return result;
}

async function loadCompactProfileFromDb(): Promise<CompactProfileCachePayload> {
  const prisma = getPrisma() as unknown as FinancePrismaClient;
  const [snapshot, loan] = await Promise.all([
    getUserProfileSnapshot(),
    computeLoanTotalsInTx(prisma),
  ]);

  return {
    goals: snapshot.goals,
    habits: snapshot.habits,
    scheduleWindows: snapshot.scheduleWindows,
    isEmpty: snapshot.isEmpty,
    missingSlots: snapshot.missingSlots,
    debtPaidPaise: loan.paidPaise,
    debtRemainingPaise: loan.remainingPaise,
    debtPrincipalPaise: loan.totalPrincipalPaise,
    percentPaid: loan.percentPaid,
    loanConfigured: loan.isConfigured,
  };
}

/**
 * Loads all chat/integration provider keys in one Postgres query with env fallback.
 * Never logs key material.
 */
async function loadProviderKeysFromDbAndEnv(): Promise<CachedProviderKeys> {
  const result = {} as CachedProviderKeys;
  for (const name of HOT_KEY_NAMES) {
    result[name] = process.env[HOT_KEY_ENV_MAP[name]]?.trim() || null;
  }

  try {
    const prisma = getPrisma();
    const rows = await prisma.providerSecret.findMany({
      where: { provider: { in: [...HOT_KEY_NAMES] } },
      select: {
        provider: true,
        ciphertext: true,
        iv: true,
        authTag: true,
      },
    });

    for (const row of rows) {
      if (!HOT_KEY_NAMES.includes(row.provider as HotCachedKeyName)) continue;
      if (!row.ciphertext || !row.iv || !row.authTag) continue;
      try {
        const decrypted = decryptSecret({
          ciphertext: row.ciphertext,
          iv: row.iv,
          authTag: row.authTag,
        });
        if (decrypted) {
          result[row.provider as HotCachedKeyName] = decrypted;
        }
      } catch {
        // Keep environment fallback without logging secret material.
      }
    }
  } catch {
    // Keep environment fallback if DB query is temporarily unavailable.
  }

  return result;
}

export function compactProfileToSnapshot(
  compact: CompactProfileCachePayload,
): UserProfileSnapshot {
  return {
    goals: compact.goals,
    habits: compact.habits,
    scheduleWindows: compact.scheduleWindows,
    isEmpty: compact.isEmpty,
    missingSlots: compact.missingSlots,
  };
}

export function compactProfileToLoanTotals(
  compact: CompactProfileCachePayload,
): LoanTotalsSnapshot {
  const toRupees = (paise: number) => Math.round(paise) / 100;
  return {
    isConfigured: compact.loanConfigured,
    totalPrincipalPaise: compact.debtPrincipalPaise,
    paidPaise: compact.debtPaidPaise,
    remainingPaise: compact.debtRemainingPaise,
    totalPrincipalRupees:
      compact.debtPrincipalPaise !== null
        ? toRupees(compact.debtPrincipalPaise)
        : null,
    paidRupees: toRupees(compact.debtPaidPaise),
    remainingRupees:
      compact.debtRemainingPaise !== null
        ? toRupees(compact.debtRemainingPaise)
        : null,
    percentPaid: compact.percentPaid,
  };
}

/**
 * Loads persona, compact profile, and decrypted provider keys via a single Redis MGET,
 * reading Neon only for cache misses or when Redis is unconfigured.
 */
export async function loadJarvisTurnHotContext(
  options?: LoadHotContextOptions,
): Promise<HotJarvisTurnContext> {
  const loadPersonaFn = options?.loadPersona ?? getActivePersona;
  const loadProfileFn = options?.loadProfile ?? loadCompactProfileFromDb;
  const loadKeysFn = options?.loadKeys ?? loadProviderKeysFromDbAndEnv;

  const redis = await resolveRedisForHotCache(options?.redis);

  if (!redis) {
    const [persona, compactProfile, providerKeys] = await Promise.all([
      loadPersonaFn(),
      loadProfileFn(),
      loadKeysFn(),
    ]);

    return {
      persona,
      profileSnapshot: compactProfileToSnapshot(compactProfile),
      compactProfile,
      providerKeys,
      cacheStatus: "disabled",
    };
  }

  let cachedPersona: PersonaConfigItem | null = null;
  let cachedProfile: CompactProfileCachePayload | null = null;
  let cachedKeys: CachedProviderKeys | null = null;

  try {
    const [rawPersona, rawProfile, rawKeys] = await redis.mget<
      [unknown, unknown, unknown]
    >(JARVIS_HOT_PERSONA_KEY, JARVIS_HOT_PROFILE_KEY, JARVIS_HOT_KEYS_KEY);

    cachedPersona = parseCachedPersona(rawPersona);
    cachedProfile = parseCachedProfile(rawProfile);
    cachedKeys = parseCachedKeys(rawKeys);
  } catch {
    // Fall back gracefully to direct DB reads if Redis MGET fails.
  }

  const hits = [cachedPersona, cachedProfile, cachedKeys].filter(
    Boolean,
  ).length;
  const cacheStatus: HotJarvisTurnContext["cacheStatus"] =
    hits === 3 ? "hit" : hits > 0 ? "partial" : "miss";

  const [persona, compactProfile, providerKeys] = await Promise.all([
    cachedPersona ? Promise.resolve(cachedPersona) : loadPersonaFn(),
    cachedProfile ? Promise.resolve(cachedProfile) : loadProfileFn(),
    cachedKeys ? Promise.resolve(cachedKeys) : loadKeysFn(),
  ]);

  const backfillTasks: Promise<unknown>[] = [];
  if (!cachedPersona) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_PERSONA_KEY, persona, { ex: HOT_CACHE_TTL_SECONDS })
        .catch(() => {}),
    );
  }
  if (!cachedProfile) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_PROFILE_KEY, compactProfile, {
          ex: HOT_CACHE_TTL_SECONDS,
        })
        .catch(() => {}),
    );
  }
  if (!cachedKeys) {
    backfillTasks.push(
      redis
        .set(JARVIS_HOT_KEYS_KEY, providerKeys, { ex: HOT_CACHE_TTL_SECONDS })
        .catch(() => {}),
    );
  }

  if (backfillTasks.length > 0) {
    await Promise.all(backfillTasks);
  }

  return {
    persona,
    profileSnapshot: compactProfileToSnapshot(compactProfile),
    compactProfile,
    providerKeys,
    cacheStatus,
  };
}

async function deleteHotKeys(
  keys: string[],
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  const redis = await resolveRedisForHotCache(redisOverride);
  if (!redis || keys.length === 0) return;

  try {
    await redis.del(...keys);
  } catch {
    // Non-fatal: cache TTL bounds staleness to 10 minutes.
  }
}

export async function invalidatePersonaHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_PERSONA_KEY], redisOverride);
}

export async function invalidateProfileHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_PROFILE_KEY], redisOverride);
}

export async function invalidateKeysHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys([JARVIS_HOT_KEYS_KEY], redisOverride);
}

export async function invalidateAllJarvisHotCache(
  redisOverride?: HotCacheRedisClient | null,
): Promise<void> {
  await deleteHotKeys(
    [JARVIS_HOT_PERSONA_KEY, JARVIS_HOT_PROFILE_KEY, JARVIS_HOT_KEYS_KEY],
    redisOverride,
  );
}
